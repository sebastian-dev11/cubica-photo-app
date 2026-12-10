const test = require('node:test');
const assert = require('node:assert/strict');
const {
  clasificarRecursos,
  crearProtecciones,
  ejecutarProceso,
  parsearOpciones
} = require('../scripts/limpiarAlmacenamiento');
const loadModule = require('./helpers/loadModule.cjs');

const AHORA = new Date('2026-11-24T12:00:00Z');
const LIMITE = new Date('2026-11-23T12:00:00Z');
const ANTIGUO = '2026-11-01T00:00:00Z';
const r2 = (key, extra = {}) => ({
  storageProvider: 'r2', storageKey: key, url: `r2://${key}`,
  bytes: 10, lastModified: ANTIGUO, ...extra
});
const cloud = (publicId, extra = {}) => ({
  storageProvider: 'cloudinary', publicId, resourceType: 'image',
  bytes: 10, lastModified: ANTIGUO, ...extra
});
const datosBase = () => ({
  informes: [{ _id: 'informe-1', ...r2('informes/final.pdf') }],
  versiones: [], imagenes: [], actas: []
});
const opciones = (args = []) => parsearOpciones(args, { STORAGE_PROVIDER: 'r2' });
const ejecutar = (args = []) => opciones(['--ejecutar', '--confirmar=ELIMINAR', ...args]);

function dependencias(datos = datosBase(), archivos = [r2('evidencias/sesion/huerfana.jpg')]) {
  const borrados = [];
  const reportes = [];
  return {
    borrados,
    reportes,
    deps: {
      env: {},
      ahora: () => AHORA,
      leerReferencias: async () => datos,
      escribirReporte: async (reporte) => reportes.push(JSON.parse(JSON.stringify(reporte))),
      storage: {
        listObjects: async ({ provider }) => archivos.filter((file) => file.storageProvider === provider),
        deleteObjects: async (files, { provider }) => {
          borrados.push({ files, provider });
          return files.map((file) => ({ ...file, ok: true, error: null }));
        }
      }
    }
  };
}

test('opciones: simulación predeterminada, proveedor activo y confirmación doble', () => {
  assert.equal(opciones().ejecutar, false);
  assert.equal(opciones().proveedor, 'r2');
  assert.equal(opciones().minAntiguedadHoras, 24);
  assert.equal(opciones(['--proveedor=todos']).proveedor, 'todos');
  assert.throws(() => opciones(['--ejecutar']), /confirmar=ELIMINAR/);
  assert.throws(() => opciones(['--proveedor=otro']), /r2, cloudinary o todos/);
  for (const valor of ['0', '-1', 'NaN', 'Infinity', '']) {
    assert.throws(() => opciones([`--min-antiguedad-horas=${valor}`]), /al menos 1 hora/);
  }
  assert.throws(() => opciones(['--confirmar=SI']), /desconocido/);
  assert.equal(opciones(['--min-antiguedad-horas=48']).minAntiguedadHoras, 48);
});

test('protege informes, fuentes, versiones/snapshots, evidencias y actas pendientes en ambos proveedores', () => {
  const datos = datosBase();
  datos.informes[0].evidenciasPrevias = [r2('evidencias/sesion/persistente.jpg')];
  datos.informes.push({ _id: 'legacy', ...cloud('informes/final.pdf') });
  datos.versiones.push({
    _id: 'version-1',
    pdf: r2('informes/version.pdf'),
    acta: cloud('actas/sesion/persistente.pdf'),
    snapshot: {
      ...cloud('informes/antiguo.pdf'),
      evidenciasPosteriores: [cloud('evidencias/sesion/historica')]
    }
  });
  datos.imagenes.push(r2('evidencias/sesion/pendiente.jpg'), cloud('evidencias/sesion/pendiente'));
  datos.actas.push({
    _id: 'acta-1',
    acta: r2('actas/sesion/pendiente.pdf'),
    imagenes: [cloud('actas/sesion/imagenes/pendiente')]
  });
  const protecciones = crearProtecciones(datos, { R2_PROTECTED_KEYS: 'actas/sesion/protegida.pdf' });
  assert.deepEqual(protecciones.sinReferencia, []);
  const files = [
    r2('informes/no-referenciado.pdf'),
    r2('evidencias/sesion/persistente.jpg'),
    r2('evidencias/sesion/pendiente.jpg'),
    r2('actas/sesion/pendiente.pdf'),
    r2('actas/sesion/protegida.pdf'),
    r2('otra-carpeta/privado.jpg'),
    r2('actas/sesion/reciente.jpg', { lastModified: AHORA.toISOString() }),
    r2('actas/sesion/sin-fecha.jpg', { lastModified: null }),
    r2('actas/sesion/fecha-invalida.jpg', { lastModified: 'no es fecha' }),
    r2('actas//sesion/extra.jpg'),
    cloud('actas/sesion/persistente.pdf'),
    cloud('evidencias/sesion/historica'),
    cloud('evidencias/sesion/pendiente'),
    cloud('actas/sesion/imagenes/pendiente'),
    cloud('informes/sin-registro.pdf', { resourceType: 'raw' }),
    cloud('LOGO_CUBICA'),
    r2('evidencias/sesion/huerfana.jpg'),
    cloud('actas/sesion/huerfana.pdf', { resourceType: 'raw' })
  ];
  const clasificacion = clasificarRecursos(files, protecciones, LIMITE);
  assert.deepEqual(clasificacion.candidatos, files.slice(-2));
  assert.equal(clasificacion.conservar.length, files.length - 2);
});

test('una referencia R2 no se confunde con un publicId igual de Cloudinary', () => {
  const datos = datosBase();
  datos.imagenes.push(r2('evidencias/sesion/mismo-id'));
  const files = [r2('evidencias/sesion/mismo-id'), cloud('evidencias/sesion/mismo-id')];
  const resultado = clasificarRecursos(files, crearProtecciones(datos, {}), LIMITE);
  assert.deepEqual(resultado.candidatos, [files[1]]);
});

test('una fecha límite desbordada o inválida cancela la clasificación', () => {
  assert.throws(() => clasificarRecursos(
    [r2('actas/sesion/huerfana.pdf')], crearProtecciones(datosBase(), {}), new Date(NaN)
  ), /fecha límite/);
});

test('las referencias heredadas solo con URL protegen raw e image, y las URI R2 se reconocen', () => {
  const datos = datosBase();
  datos.informes.push({
    _id: 'legacy',
    url: 'https://res.cloudinary.com/demo/image/upload/v123/actas/sesion/heredado.pdf'
  });
  datos.imagenes.push({ url: 'r2://evidencias/sesion/solo-url.jpg' });
  const protecciones = crearProtecciones(datos, {});
  assert.ok(protecciones.protegidos.cloudinary.has('actas/sesion/heredado'));
  assert.ok(protecciones.protegidos.cloudinary.has('actas/sesion/heredado.pdf'));
  assert.ok(protecciones.protegidos.r2.has('evidencias/sesion/solo-url.jpg'));
  assert.deepEqual(protecciones.sinReferencia, []);
});

test('la simulación nunca borra y genera un reporte por proveedor', async () => {
  const { deps, borrados, reportes } = dependencias(datosBase(), [
    r2('evidencias/sesion/huerfana.jpg'), cloud('actas/sesion/huerfana')
  ]);
  const reporte = await ejecutarProceso(opciones(['--proveedor=todos']), deps);
  assert.equal(borrados.length, 0);
  assert.equal(reportes.length, 1);
  assert.equal(reporte.modo, 'SIMULACION');
  assert.equal(reporte.mongo.modificado, false);
  assert.equal(reporte.almacenamiento.r2.candidatos.length, 1);
  assert.equal(reporte.almacenamiento.cloudinary.candidatos.length, 1);
});

test('la ejecución elimina únicamente huérfanos por proveedor y conserva MongoDB', async () => {
  const { deps, borrados, reportes } = dependencias(datosBase(), [
    r2('informes/final.pdf'), r2('actas/sesion/huerfana.pdf'),
    cloud('evidencias/sesion/huerfana'), cloud('informes/no-tocar.pdf')
  ]);
  const reporte = await ejecutarProceso(ejecutar(['--proveedor=todos']), deps);
  assert.deepEqual(borrados.map(({ provider }) => provider), ['r2', 'cloudinary']);
  assert.ok(borrados.every(({ files }) => files.length === 1));
  assert.equal(reporte.errores.length, 0);
  assert.equal(reporte.almacenamiento.r2.eliminados.length, 1);
  assert.equal(reporte.almacenamiento.cloudinary.eliminados.length, 1);
  assert.equal(reporte.mongo.modificado, false);
  assert.ok(reportes.length >= 3);
});

test('bloquea referencias incompletas y exige permiso explícito si no hay informes', async () => {
  const datos = datosBase();
  datos.imagenes.push({ _id: 'incompleta', storageProvider: 'r2', publicId: 'falta-la-clave' });
  const incompleta = dependencias(datos);
  await assert.rejects(ejecutarProceso(ejecutar(), incompleta.deps), /referencias no reconocibles/);
  assert.equal(incompleta.borrados.length, 0);
  const vacia = dependencias({ informes: [], versiones: [], imagenes: [], actas: [] });
  await assert.rejects(ejecutarProceso(ejecutar(), vacia.deps), /No hay informes/);
  assert.equal(vacia.borrados.length, 0);
  await ejecutarProceso(ejecutar(['--permitir-sin-informes']), vacia.deps);
  assert.equal(vacia.borrados.length, 1);
});

test('sin confirmación, sin MongoDB o sin reporte inicial no puede borrar', async () => {
  const { deps, borrados } = dependencias();
  await assert.rejects(ejecutarProceso({ ...ejecutar(), confirmado: false }, deps), /confirmación explícita/);
  await assert.rejects(ejecutarProceso(ejecutar(), {
    ...deps, leerReferencias: async () => { throw new Error('MongoDB no disponible'); }
  }), /MongoDB no disponible/);
  await assert.rejects(ejecutarProceso(ejecutar(), {
    ...deps, escribirReporte: async () => { throw new Error('disco lleno'); }
  }), /disco lleno/);
  assert.equal(borrados.length, 0);
});

test('una referencia añadida entre el inventario y la eliminación se omite', async () => {
  const fixture = dependencias();
  let lecturas = 0;
  fixture.deps.leerReferencias = async () => {
    const datos = datosBase();
    if (++lecturas > 1) datos.imagenes.push(r2('evidencias/sesion/huerfana.jpg'));
    return datos;
  };
  const reporte = await ejecutarProceso(ejecutar(), fixture.deps);
  assert.equal(reporte.almacenamiento.r2.eliminados.length, 0);
  assert.equal(reporte.almacenamiento.r2.omitidos.length, 1);
  assert.equal(fixture.borrados.length, 0);
});

test('un fallo parcial queda en el reporte final y no dispara escrituras a MongoDB', async () => {
  const { deps, reportes } = dependencias();
  deps.storage.deleteObjects = async (files) => files.map((file) => ({
    ...file, ok: false, error: 'AccessDenied'
  }));
  const reporte = await ejecutarProceso(ejecutar(), deps);
  assert.equal(reporte.errores.length, 1);
  assert.equal(reporte.almacenamiento.r2.eliminados.length, 0);
  assert.equal(reportes.at(-1).errores[0].error, 'AccessDenied');
  assert.equal(reporte.mongo.modificado, false);
});

test('el CLI y el alias validan argumentos antes de conectarse a MongoDB', async () => {
  let conexiones = 0;
  const proceso = { env: { STORAGE_PROVIDER: 'r2' } };
  const limpieza = loadModule('scripts/limpiarAlmacenamiento.js', {
    dotenv: { config() {} },
    mongoose: { connect() { conexiones++; throw new Error('no conectar'); } }
  }, { process: proceso, console: { error() {}, log() {} } });
  await limpieza.main(['--ejecutar']);
  assert.equal(proceso.exitCode, 1);
  assert.equal(conexiones, 0);
  const alias = loadModule('scripts/limpiarCloudinary.js', { './limpiarAlmacenamiento': limpieza });
  assert.equal(alias.main, limpieza.main);
});

test('el CLI consulta las cuatro colecciones sin escribir y devuelve código 1 ante fallos parciales', async () => {
  const selecciones = [];
  const conexiones = [];
  const reportes = [];
  const datos = datosBase();
  const modelo = (nombre) => ({
    find(query) {
      assert.deepEqual(query, {});
      return {
        select(campos) {
          selecciones.push({ nombre, campos });
          return { lean: async () => datos[nombre] };
        }
      };
    },
    deleteMany() { assert.fail('No debe borrar documentos'); },
    updateMany() { assert.fail('No debe modificar documentos'); }
  });
  const proceso = {
    env: { STORAGE_PROVIDER: 'r2', MONGO_URI: 'mongodb://mock-no-conectar' },
    cwd: () => 'reportes-de-prueba'
  };
  const limpieza = loadModule('scripts/limpiarAlmacenamiento.js', {
    fs: { writeFileSync: (archivo, contenido) => reportes.push(JSON.parse(contenido)) },
    dotenv: { config() {} },
    mongoose: {
      connection: { readyState: 1 },
      connect: async (uri, opciones) => conexiones.push({ uri, opciones }),
      disconnect: async () => conexiones.push('desconectado')
    },
    '../models/informe': modelo('informes'),
    '../models/informeVersion': modelo('versiones'),
    '../models/imagen': modelo('imagenes'),
    '../models/actaDocumento': modelo('actas'),
    '../utils/objectStorage': {
      ...require('../utils/objectStorage'),
      listObjects: async () => [r2('actas/sesion/huerfana.pdf')],
      deleteObjects: async (files) => files.map((file) => ({
        ...file, ok: false, error: 'fallo parcial simulado'
      }))
    }
  }, { process: proceso, console: { error() {}, log() {}, warn() {} } });
  await limpieza.main(['--ejecutar', '--confirmar=ELIMINAR']);
  assert.equal(proceso.exitCode, 1);
  assert.deepEqual(conexiones, [
    { uri: 'mongodb://mock-no-conectar', opciones: { autoIndex: false, autoCreate: false } },
    'desconectado'
  ]);
  assert.equal(selecciones.length, 8);
  assert.ok(selecciones.find(({ nombre }) => nombre === 'informes').campos.includes('storageProvider storageKey'));
  assert.ok(selecciones.find(({ nombre }) => nombre === 'versiones').campos.includes('pdf snapshot'));
  assert.equal(reportes.at(-1).errores[0].error, 'fallo parcial simulado');
  assert.equal(reportes.at(-1).mongo.modificado, false);
});
