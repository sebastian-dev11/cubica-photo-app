const fs = require('fs');
const path = require('path');
const objectStorage = require('../utils/objectStorage');

const LOGOS_PROTEGIDOS = [
  'LOGO_CUBICA',
  'D1_LOGO_NUEVO',
  'LOGO_CUBICA_NUEVO_v3rsq5',
  'D1_LOGO_NUEVO_kj1bdh',
  'LOGO_CUBICA_TRANSPARENTE_gfjdep'
];

function parsearOpciones(argumentos, env = process.env) {
  const opciones = {
    proveedor: String(env.STORAGE_PROVIDER || 'cloudinary').trim().toLowerCase(),
    ejecutar: false,
    permitirSinInformes: false,
    ayuda: false,
    minAntiguedadHoras: Number(env.STORAGE_CLEANUP_MIN_AGE_HOURS || 24)
  };
  let confirmacion = false;

  for (const argumento of argumentos) {
    if (argumento === '--ejecutar') opciones.ejecutar = true;
    else if (argumento === '--confirmar=ELIMINAR') confirmacion = true;
    else if (argumento === '--permitir-sin-informes') opciones.permitirSinInformes = true;
    else if (argumento === '--ayuda' || argumento === '--help') opciones.ayuda = true;
    else if (argumento.startsWith('--proveedor=')) {
      opciones.proveedor = argumento.slice('--proveedor='.length).toLowerCase();
    } else if (argumento.startsWith('--min-antiguedad-horas=')) {
      opciones.minAntiguedadHoras = Number(argumento.slice('--min-antiguedad-horas='.length));
    } else {
      throw new Error(`Argumento desconocido: ${argumento}`);
    }
  }

  if (!['r2', 'cloudinary', 'todos'].includes(opciones.proveedor)) {
    throw new Error('--proveedor debe ser r2, cloudinary o todos.');
  }
  if (!Number.isFinite(opciones.minAntiguedadHoras) || opciones.minAntiguedadHoras < 1) {
    throw new Error('La antigüedad mínima debe ser de al menos 1 hora.');
  }
  if (opciones.ejecutar && !confirmacion) {
    throw new Error('Para eliminar debes usar --ejecutar --confirmar=ELIMINAR.');
  }
  return { ...opciones, confirmado: confirmacion };
}

function tieneReferencia(archivo) {
  return Boolean(archivo && (
    archivo.url || archivo.storageKey || archivo.publicId || archivo.public_id
  ));
}

function crearProtecciones(datos, env = process.env) {
  const protegidos = {
    cloudinary: new Set([
      ...LOGOS_PROTEGIDOS,
      ...String(env.CLOUDINARY_PROTECTED_PUBLIC_IDS || '').split(',').map((id) => id.trim()).filter(Boolean)
    ]),
    r2: new Set(
      String(env.R2_PROTECTED_KEYS || '').split(',').map((key) => key.trim()).filter(Boolean)
    )
  };
  const sinReferencia = [];

  function proteger(archivo, origen, resourceType, obligatorio = false) {
    if (!tieneReferencia(archivo)) {
      if (obligatorio) sinReferencia.push(origen);
      return;
    }
    try {
      const proveedor = objectStorage.getProvider(archivo);
      const id = proveedor === 'r2'
        ? objectStorage.getStorageKey(archivo)
        : archivo.publicId || archivo.public_id ||
          objectStorage.getCloudinaryPublicId(archivo, resourceType);
      if (!protegidos[proveedor] || !id) {
        sinReferencia.push(origen);
        return;
      }
      protegidos[proveedor].add(id);
      if (proveedor === 'cloudinary') {
        // Protege también PDFs heredados cargados como image en lugar de raw.
        for (const tipo of ['image', 'raw']) {
          const desdeUrl = objectStorage.getCloudinaryPublicId(archivo, tipo);
          if (desdeUrl) protegidos.cloudinary.add(desdeUrl);
        }
      }
    } catch {
      sinReferencia.push(origen);
    }
  }

  function protegerFuentes(documento, origen) {
    for (const campo of ['evidenciasPrevias', 'evidenciasPosteriores', 'actaImagenes']) {
      for (const [indice, archivo] of (documento[campo] || []).entries()) {
        proteger(archivo, `${origen}.${campo}[${indice}]`, 'image', true);
      }
    }
    proteger(documento.acta, `${origen}.acta`, 'raw');
  }

  for (const informe of datos.informes) {
    const origen = `informe:${informe._id}`;
    proteger(informe, origen, 'raw', true);
    protegerFuentes(informe, origen);
  }
  for (const version of datos.versiones) {
    const origen = `version:${version._id}`;
    if (![version, version.pdf, version.snapshot].some(tieneReferencia)) {
      sinReferencia.push(origen);
    }
    proteger(version, origen, 'raw');
    proteger(version.pdf, `${origen}.pdf`, 'raw');
    protegerFuentes(version, origen);
    if (version.snapshot) {
      proteger(version.snapshot, `${origen}.snapshot`, 'raw');
      protegerFuentes(version.snapshot, `${origen}.snapshot`);
    }
  }
  for (const imagen of datos.imagenes) {
    proteger(imagen, `imagen:${imagen._id}`, 'image', true);
  }
  for (const acta of datos.actas) {
    const origen = `acta:${acta._id}`;
    proteger(acta.acta, `${origen}.pdf`, 'raw');
    for (const [indice, imagen] of (acta.imagenes || []).entries()) {
      proteger(imagen, `${origen}.imagenes[${indice}]`, 'image', true);
    }
  }
  return { protegidos, sinReferencia };
}

function clasificarRecursos(recursos, protecciones, fechaLimite) {
  if (!(fechaLimite instanceof Date) || !Number.isFinite(fechaLimite.getTime())) {
    throw new Error('La fecha límite de limpieza no es válida.');
  }
  const conservar = [];
  const candidatos = [];

  for (const recurso of recursos) {
    const proveedor = recurso.storageProvider;
    const id = proveedor === 'r2' ? recurso.storageKey : recurso.publicId;
    let motivo = null;

    if (id?.startsWith('informes/')) motivo = 'prefijo de informes finales';
    else if (protecciones.protegidos[proveedor]?.has(id)) motivo = 'referencia o protección explícita';
    else if (!/^(?:evidencias|actas)\//.test(id || '')) motivo = 'fuera de los prefijos temporales';
    else if (proveedor === 'r2' && objectStorage.getStorageKey(recurso) !== id) {
      motivo = 'clave no canónica';
    } else {
      const fecha = recurso.lastModified ? new Date(recurso.lastModified).getTime() : NaN;
      if (!Number.isFinite(fecha)) motivo = 'sin fecha de modificación verificable';
      else if (fecha >= fechaLimite.getTime()) motivo = 'archivo reciente';
    }

    if (motivo) conservar.push({ ...recurso, motivo });
    else candidatos.push(recurso);
  }
  return { conservar, candidatos };
}

async function obtenerReferencias() {
  const Informe = require('../models/informe');
  const InformeVersion = require('../models/informeVersion');
  const Imagen = require('../models/imagen');
  const ActaDocumento = require('../models/actaDocumento');
  const campos = 'url publicId public_id storageProvider storageKey evidenciasPrevias evidenciasPosteriores acta actaImagenes';
  const [informes, versiones, imagenes, actas] = await Promise.all([
    Informe.find({}).select(campos).lean(),
    InformeVersion.find({}).select(`${campos} pdf snapshot`).lean(),
    Imagen.find({}).select('url publicId public_id storageProvider storageKey').lean(),
    ActaDocumento.find({}).select('acta imagenes').lean()
  ]);
  return { informes, versiones, imagenes, actas };
}

function guardarReporte(reporte) {
  fs.writeFileSync(reporte.archivoReporte, JSON.stringify(reporte, null, 2), {
    encoding: 'utf8',
    mode: 0o600
  });
}

async function ejecutarProceso(opciones, {
  storage = objectStorage,
  leerReferencias = obtenerReferencias,
  escribirReporte = guardarReporte,
  ahora = () => new Date(),
  env = process.env
} = {}) {
  // Las opciones también se validan al invocar la función sin pasar por el CLI.
  if (opciones.ejecutar && opciones.confirmado !== true) {
    throw new Error('La eliminación requiere confirmación explícita.');
  }
  if (!['r2', 'cloudinary', 'todos'].includes(opciones.proveedor) ||
      !Number.isFinite(opciones.minAntiguedadHoras) || opciones.minAntiguedadHoras < 1) {
    throw new Error('Proveedor o antigüedad mínima no válidos.');
  }
  const proveedores = opciones.proveedor === 'todos'
    ? ['r2', 'cloudinary']
    : [opciones.proveedor];
  const inicio = ahora();
  const fechaLimite = new Date(inicio.getTime() - opciones.minAntiguedadHoras * 3600000);
  const listados = await Promise.all(
    proveedores.map((provider) => storage.listObjects({ provider }))
  );
  // Se consultan las referencias después del listado para proteger subidas recientes.
  const datos = await leerReferencias();
  const protecciones = crearProtecciones(datos, env);
  const bloqueos = [];
  if (protecciones.sinReferencia.length) {
    bloqueos.push('Hay referencias no reconocibles en MongoDB; corrígelas antes de eliminar.');
  }
  if (!datos.informes.length && !opciones.permitirSinInformes) {
    bloqueos.push('No hay informes. Usa --permitir-sin-informes solo si es intencional.');
  }
  const reporte = {
    generadoEn: inicio.toISOString(),
    modo: opciones.ejecutar ? 'ELIMINACION' : 'SIMULACION',
    proveedor: opciones.proveedor,
    minAntiguedadHoras: opciones.minAntiguedadHoras,
    archivoReporte: path.join(
      process.cwd(), `limpieza-almacenamiento-${inicio.toISOString().replace(/[:.]/g, '-')}.json`
    ),
    mongo: {
      informes: datos.informes.length,
      versiones: datos.versiones.length,
      imagenesPendientes: datos.imagenes.length,
      actasPendientes: datos.actas.length,
      modificado: false,
      sinReferencia: protecciones.sinReferencia
    },
    bloqueos,
    protegidos: Object.fromEntries(
      proveedores.map((provider) => [provider, [...protecciones.protegidos[provider]].sort()])
    ),
    almacenamiento: {},
    errores: []
  };

  for (const [indice, proveedor] of proveedores.entries()) {
    const clasificacion = clasificarRecursos(listados[indice], protecciones, fechaLimite);
    reporte.almacenamiento[proveedor] = {
      encontrados: listados[indice].length,
      ...clasificacion,
      bytesCandidatos: clasificacion.candidatos.reduce((total, file) => total + Number(file.bytes || 0), 0),
      eliminados: [],
      omitidos: [],
      errores: []
    };
  }
  // Si el reporte inicial no se puede guardar, no se ejecuta ningún borrado.
  await escribirReporte(reporte);
  if (!opciones.ejecutar) return reporte;
  if (bloqueos.length) throw new Error(bloqueos.join(' '));

  try {
    for (const proveedor of proveedores) {
      const estado = reporte.almacenamiento[proveedor];
      if (!estado.candidatos.length) continue;
      // Una nueva consulta evita usar referencias obsoletas de la simulación.
      const datosActuales = await leerReferencias();
      if (!datosActuales.informes.length && !opciones.permitirSinInformes) {
        throw new Error('Ya no hay informes; se detiene la eliminación.');
      }
      const actuales = crearProtecciones(datosActuales, env);
      if (actuales.sinReferencia.length) {
        throw new Error('Aparecieron referencias no reconocibles; se detiene la eliminación.');
      }
      const revisados = clasificarRecursos(estado.candidatos, actuales, fechaLimite);
      estado.omitidos = revisados.conservar;
      if (!revisados.candidatos.length) continue;
      const resultados = await storage.deleteObjects(revisados.candidatos, { provider: proveedor });
      estado.eliminados = resultados.filter((resultado) => resultado.ok);
      estado.errores = resultados.filter((resultado) => !resultado.ok);
      reporte.errores.push(...estado.errores);
      await escribirReporte(reporte);
    }
  } catch (error) {
    reporte.errores.push({ error: error.message || String(error) });
  } finally {
    reporte.finalizadoEn = ahora().toISOString();
    await escribirReporte(reporte);
  }
  return reporte;
}

function imprimirResumen(reporte) {
  console.log(`Modo: ${reporte.modo}. Proveedor: ${reporte.proveedor}.`);
  for (const [proveedor, estado] of Object.entries(reporte.almacenamiento)) {
    console.log(
      `${proveedor}: ${estado.encontrados} encontrados, ${estado.candidatos.length} candidatos, ` +
      `${estado.eliminados.length} eliminados, ${estado.omitidos.length} omitidos, ${estado.errores.length} errores.`
    );
  }
  for (const bloqueo of reporte.bloqueos) console.warn(bloqueo);
  console.log('MongoDB no se modifica. Se conservan informes, historial y archivos referenciados.');
  console.log(`Reporte: ${reporte.archivoReporte}`);
  if (reporte.modo === 'SIMULACION') console.log('No se eliminó ningún recurso.');
}

async function main(argumentos = process.argv.slice(2)) {
  require('dotenv').config({ quiet: true });
  let mongoose;
  try {
    const opciones = parsearOpciones(argumentos);
    if (opciones.ayuda) {
      console.log(
        'Uso: npm run limpiar -- [--proveedor=r2|cloudinary|todos] ' +
        '[--min-antiguedad-horas=24] [--ejecutar --confirmar=ELIMINAR] [--permitir-sin-informes]\n' +
        'Por defecto solo simula sobre STORAGE_PROVIDER. Solo considera huérfanos en evidencias/ y actas/.'
      );
      return;
    }
    const mongoUri = (
      process.env.MONGODB_URI || process.env.MONGO_URI ||
      process.env.MONGO_URL || process.env.DATABASE_URL || ''
    ).trim();
    if (!mongoUri) throw new Error('No se encontró la URI de MongoDB en el archivo .env.');
    mongoose = require('mongoose');
    await mongoose.connect(mongoUri, { autoIndex: false, autoCreate: false });
    const reporte = await ejecutarProceso(opciones);
    imprimirResumen(reporte);
    if (reporte.errores.length) {
      console.error('Limpieza incompleta. Revisa los errores del reporte antes de reintentar.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error('Error en la limpieza:', error.message || error);
    process.exitCode = 1;
  } finally {
    if (mongoose && mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }
}

if (require.main === module) main();

module.exports = {
  clasificarRecursos,
  crearProtecciones,
  ejecutarProceso,
  main,
  parsearOpciones
};
