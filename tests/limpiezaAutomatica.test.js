const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const objectStorage = require('../utils/objectStorage');
const loadModule = require('./helpers/loadModule.cjs');

const SESION = 'sesion-prueba-123';

function referencia(proveedor, key, extra = {}) {
  return {
    storageProvider: proveedor,
    storageKey: proveedor === 'r2' ? key : '',
    publicId: key,
    public_id: key,
    url: proveedor === 'r2'
      ? `r2://${key}`
      : `https://res.cloudinary.com/demo/image/upload/v123/${key}.jpg`,
    ...extra
  };
}

function prepararRuta(proveedor = 'r2', opciones = {}) {
  const evidencias = [
    referencia(proveedor, `evidencias/${SESION}/antes`, { _id: 'antes', tipo: 'previa' }),
    referencia(proveedor, `evidencias/${SESION}/despues`, { _id: 'despues', tipo: 'posterior' })
  ];
  const acta = referencia(proveedor, `actas/${SESION}/acta.pdf`);
  const pagina = referencia(proveedor, `actas/${SESION}/imagenes/1`);
  const actasEnMemoria = {
    [SESION]: { acta, imagenes: [pagina] }
  };
  const estado = {
    evidencias, actasEnMemoria,
    orden: [], borrados: [], consultasBorrado: [], optimizadas: [],
    intentos: new Map(), temporales: new Set(), guardadosActa: 0, actasRetiradas: 0,
    logs: []
  };
  if (opciones.evidenciaExtra) {
    evidencias.push(referencia(proveedor, `evidencias/${SESION}/extra`, { _id: 'extra', tipo: 'previa' }));
  }
  if (opciones.cantidades) {
    evidencias.length = 0;
    for (const tipo of ['previa', 'posterior']) {
      for (let i = 0; i < opciones.cantidades[tipo]; i++) {
        evidencias.push(referencia(proveedor, `evidencias/${SESION}/${tipo}-${i}`, {
          _id: `${tipo}-${i}`, tipo
        }));
      }
    }
  }
  const carpetas = new Set();
  const fsMock = {
    existsSync: (archivo) => estado.temporales.has(archivo) || carpetas.has(archivo),
    mkdirSync: (carpeta) => carpetas.add(carpeta),
    readFileSync: () => Buffer.from('%PDF-informe-de-prueba'),
    writeFileSync: (archivo) => estado.temporales.add(archivo),
    unlinkSync: (archivo) => estado.temporales.delete(archivo),
    createWriteStream: (archivo) => {
      estado.temporales.add(archivo);
      const stream = new EventEmitter();
      stream.destroy = () => {};
      return stream;
    }
  };
  class PDFDocument {
    constructor() {
      this.page = { width: 595, height: 842, margins: { top: 50, bottom: 50, left: 50, right: 50 } };
      this.y = 300;
    }
    pipe(stream) { this.stream = stream; return stream; }
    end() { queueMicrotask(() => this.stream.emit('finish')); }
    openImage() { return { width: 800, height: 600 }; }
    heightOfString() { return 15; }
  }
  for (const method of [
    'fillColor', 'fontSize', 'text', 'moveDown', 'image', 'addPage',
    'moveTo', 'lineTo', 'strokeColor', 'lineWidth', 'stroke'
  ]) {
    PDFDocument.prototype[method] = function() { return this; };
  }
  class PDFMerger {
    async add() {}
    async save(archivo) { estado.temporales.add(archivo); }
  }
  const storage = {
    ...objectStorage,
    downloadBuffer: async () => {
      if (opciones.actaInvalida) return Buffer.from('no es PDF');
      return Buffer.from('%PDF-acta-de-prueba');
    },
    getOptimizedImageBuffer: async (file) => {
      estado.optimizadas.push(file.publicId);
      if (opciones.onOptimizar) opciones.onOptimizar(file, estado);
      if (opciones.falloImagen === file.publicId) throw new Error('descarga fallida');
      return Buffer.from('imagen-de-prueba');
    },
    deleteObject: async (file, config) => {
      estado.orden.push('borrado');
      estado.borrados.push({ file, config });
      estado.intentos.set(file.publicId, (estado.intentos.get(file.publicId) || 0) + 1);
      if (opciones.fallosBorrado?.includes(file.publicId)) throw new Error('borrado fallido');
      if (opciones.falloTransitorio === file.publicId && estado.intentos.get(file.publicId) < 3) {
        return false;
      }
      return true;
    }
  };
  const ruta = loadModule('routes/pdf.js', {
    fs: fsMock,
    pdfkit: PDFDocument,
    'pdf-merger-js': PDFMerger,
    '../models/imagen': {
      find: () => ({ sort: async () => [...evidencias] }),
      deleteMany: async (query) => {
        estado.consultasBorrado.push(query);
        const ids = query._id.$in;
        estado.evidencias = estado.evidencias.filter((imagen) => !ids.includes(imagen._id));
      }
    },
    '../models/informe': {},
    '../models/tienda': {},
    './acta': {
      actasEnMemoria,
      cargarActaEnMemoria: async () => actasEnMemoria[SESION],
      guardarActaEnDb: async () => { estado.guardadosActa++; return true; },
      eliminarActaEnDb: async () => { estado.actasRetiradas++; return true; }
    },
    '../utils/objectStorage': storage,
    '../services/informeService': {
      guardarInforme: async (params) => {
        estado.orden.push('guardar');
        estado.informe = params;
        if (opciones.falloGuardado) throw new Error('falló el guardado del informe');
        if (opciones.onGuardar) opciones.onGuardar(estado);
        estado.orden.push('guardado');
        return {
          _id: 'informe-1',
          ...referencia(proveedor, 'informes/final.pdf')
        };
      }
    },
    '../utils/pdfPreview': {
      construirNombreArchivoDescarga: () => 'informe',
      crearTokenVistaPrevia: () => {
        if (opciones.falloRespuesta) throw new Error('fallo construyendo respuesta');
        return 'token-de-prueba';
      },
      construirUrlVistaPrevia: () => 'https://app.test/pdf/token',
      verificarTokenVistaPrevia: () => null
    }
  }, {
    console: {
      log: (...args) => estado.logs.push(args),
      warn: (...args) => estado.logs.push(args),
      error: (...args) => estado.logs.push(args)
    },
    setTimeout: (callback) => callback()
  });
  const handler = ruta.stack.find((layer) => layer.route?.path === '/generar/:sesionId').route.stack[0].handle;
  const req = {
    params: { sesionId: SESION }, query: opciones.formatoDescarga ? {} : { format: 'json' },
    auth: { userId: 'usuario-1', sesionId: SESION },
    get: () => opciones.formatoDescarga ? 'application/pdf' : 'application/json'
  };
  const res = {
    statusCode: 200,
    set() { return this; },
    status(status) { this.statusCode = status; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; }
  };
  return { estado, res, ejecutar: () => handler(req, res), acta, pagina };
}

for (const proveedor of ['r2', 'cloudinary']) {
  test(`limpieza automática ${proveedor}: solo después del guardado borra fotos, acta y páginas`, async () => {
    const { ejecutar, estado, res } = prepararRuta(proveedor);
    await ejecutar();
    assert.equal(res.statusCode, 201, JSON.stringify(estado.logs));
    assert.equal(estado.borrados.length, 4);
    assert.ok(estado.orden.indexOf('guardado') < estado.orden.indexOf('borrado'));
    assert.deepEqual(estado.borrados.map(({ config }) => config.resourceType), ['image', 'image', 'raw', 'image']);
    assert.ok(estado.borrados.every(({ file }) => file.storageProvider === proveedor));
    assert.equal(estado.evidencias.length, 0);
    assert.equal(estado.actasEnMemoria[SESION], undefined);
    assert.equal(estado.actasRetiradas, 1);
    assert.equal(estado.temporales.size, 0);
  });
}

test('si falla el guardado no borra ningún original ni referencia', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2', { falloGuardado: true });
  await ejecutar();
  assert.equal(res.statusCode, 500);
  assert.equal(estado.borrados.length, 0);
  assert.equal(estado.consultasBorrado.length, 0);
  assert.equal(estado.evidencias.length, 2);
  assert.equal(estado.actasEnMemoria[SESION].imagenes.length, 1);
  assert.equal(estado.temporales.size, 0);
});

test('descargas fallidas de evidencias, páginas o acta inválida conservan todos los originales', async (t) => {
  for (const opciones of [
    { falloImagen: `evidencias/${SESION}/antes` },
    { falloImagen: `actas/${SESION}/imagenes/1` },
    { actaInvalida: true }
  ]) {
    await t.test(JSON.stringify(opciones), async () => {
      const { ejecutar, estado, res } = prepararRuta('r2', opciones);
      await ejecutar();
      assert.equal(res.statusCode, 500);
      assert.equal(estado.borrados.length, 0);
      assert.ok(!estado.orden.includes('guardar'));
      assert.equal(estado.evidencias.length, 2);
      assert.equal(estado.actasEnMemoria[SESION].imagenes.length, 1);
      assert.equal(estado.temporales.size, 0);
    });
  }
});

test('las evidencias sin pareja no se descartan ni se eliminan al generar', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2', { evidenciaExtra: true });
  await ejecutar();
  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, 'CANTIDAD_FOTOS_INVALIDA');
  assert.match(res.body.error, /Fotos previas: 2\. Fotos posteriores: 1\./);
  assert.match(res.body.error, /Agrega 1 foto en Posteriores o retira 1 de Previas/);
  assert.equal(estado.borrados.length, 0);
  assert.equal(estado.evidencias.length, 3);
  assert.equal(estado.optimizadas.length, 0);
  assert.equal(estado.temporales.size, 0);
  assert.ok(!estado.orden.includes('guardar'));
});

for (const cantidades of [
  { previa: 6, posterior: 4 },
  { previa: 4, posterior: 6 },
  { previa: 1, posterior: 2 },
  { previa: 2, posterior: 0 },
  { previa: 0, posterior: 2 }
]) {
  test(`cantidades ${cantidades.previa}/${cantidades.posterior}: explica el desequilibrio sin iniciar el PDF`, async () => {
    const { ejecutar, estado, res } = prepararRuta('r2', { cantidades });
    await ejecutar();
    const diferencia = Math.abs(cantidades.previa - cantidades.posterior);
    const faltante = cantidades.previa < cantidades.posterior ? 'Previas' : 'Posteriores';
    const sobrante = cantidades.previa < cantidades.posterior ? 'Posteriores' : 'Previas';
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.code, 'CANTIDAD_FOTOS_INVALIDA');
    assert.equal(res.body.previas, cantidades.previa);
    assert.equal(res.body.posteriores, cantidades.posterior);
    assert.ok(res.body.error.includes(`Fotos previas: ${cantidades.previa}. Fotos posteriores: ${cantidades.posterior}.`));
    assert.ok(res.body.error.includes(`en ${faltante} o retira ${diferencia} de ${sobrante}`));
    assert.match(res.body.error, /misma cantidad/);
    assert.match(res.body.error, /No se ha generado ningún informe/);
    assert.match(res.body.error, /tus fotos y el acta se conservan/);
    assert.equal(estado.evidencias.length, cantidades.previa + cantidades.posterior);
    assert.equal(estado.actasEnMemoria[SESION].imagenes.length, 1);
    assert.ok(estado.actasEnMemoria[SESION].acta);
    assert.equal(estado.borrados.length, 0);
    assert.equal(estado.consultasBorrado.length, 0);
    assert.equal(estado.guardadosActa, 0);
    assert.equal(estado.actasRetiradas, 0);
    assert.equal(estado.optimizadas.length, 0);
    assert.equal(estado.temporales.size, 0);
    assert.ok(!estado.orden.includes('guardar'));
  });
}

test('la descarga directa también devuelve el motivo y las cantidades como texto', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2', {
    cantidades: { previa: 6, posterior: 4 }, formatoDescarga: true
  });
  await ejecutar();
  assert.equal(res.statusCode, 422);
  assert.equal(typeof res.body, 'string');
  assert.match(res.body, /Fotos previas: 6\. Fotos posteriores: 4\./);
  assert.match(res.body, /Agrega 2 fotos en Posteriores o retira 2 de Previas/);
  assert.equal(estado.borrados.length, 0);
  assert.equal(estado.temporales.size, 0);
});

test('tres previas y tres posteriores sí generan el PDF: importa la igualdad, no la paridad', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2', {
    cantidades: { previa: 3, posterior: 3 }
  });
  await ejecutar();
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.ok, true);
  assert.equal(estado.evidencias.length, 0);
  assert.equal(estado.borrados.length, 8);
  assert.equal(estado.temporales.size, 0);
});

test('un borrado fallido reintenta tres veces y conserva solo sus referencias', async () => {
  const keyEvidencia = `evidencias/${SESION}/antes`;
  const keyPagina = `actas/${SESION}/imagenes/1`;
  const { ejecutar, estado, res } = prepararRuta('r2', {
    fallosBorrado: [keyEvidencia, keyPagina]
  });
  await ejecutar();
  assert.equal(res.statusCode, 201);
  assert.equal(estado.intentos.get(keyEvidencia), 3);
  assert.equal(estado.intentos.get(keyPagina), 3);
  assert.deepEqual(estado.consultasBorrado[0]._id.$in, ['despues']);
  assert.equal(estado.evidencias.length, 1);
  assert.equal(estado.actasEnMemoria[SESION].acta, null);
  assert.equal(estado.actasEnMemoria[SESION].imagenes.length, 1);
  assert.equal(estado.guardadosActa, 1);
});

test('un fallo transitorio recuperado elimina el registro solo tras el tercer intento exitoso', async () => {
  const key = `evidencias/${SESION}/antes`;
  const { ejecutar, estado } = prepararRuta('r2', { falloTransitorio: key });
  await ejecutar();
  assert.equal(estado.intentos.get(key), 3);
  assert.equal(estado.evidencias.length, 0);
});

test('si falla el borrado del PDF del acta conserva su referencia para reintentar', async () => {
  const key = `actas/${SESION}/acta.pdf`;
  const { ejecutar, estado, res } = prepararRuta('r2', { fallosBorrado: [key] });
  await ejecutar();
  assert.equal(res.statusCode, 201);
  assert.equal(estado.intentos.get(key), 3);
  assert.equal(estado.actasEnMemoria[SESION].acta.publicId, key);
  assert.equal(estado.actasEnMemoria[SESION].imagenes.length, 0);
  assert.equal(estado.actasRetiradas, 0);
});

test('una sesión mixta elimina cada archivo desde su proveedor original', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2');
  Object.assign(estado.evidencias[0], referencia('cloudinary', `evidencias/${SESION}/antes`));
  estado.actasEnMemoria[SESION].acta = referencia('cloudinary', `actas/${SESION}/acta.pdf`);
  await ejecutar();
  assert.equal(res.statusCode, 201);
  assert.deepEqual(estado.borrados.map(({ file }) => file.storageProvider), ['cloudinary', 'r2', 'cloudinary', 'r2']);
  assert.equal(estado.evidencias.length, 0);
  assert.equal(estado.actasEnMemoria[SESION], undefined);
});

test('preserva páginas, actas reemplazadas y evidencias subidas durante la generación', async () => {
  const nuevaPagina = referencia('r2', `actas/${SESION}/imagenes/nueva`);
  const nuevaActa = referencia('r2', `actas/${SESION}/nueva.pdf`);
  let agregada = false;
  const { ejecutar, estado, res } = prepararRuta('r2', {
    onOptimizar(file, actual) {
      if (!agregada && file.publicId.includes('/imagenes/')) {
        actual.actasEnMemoria[SESION].imagenes.push(nuevaPagina);
        agregada = true;
      }
    },
    onGuardar(actual) {
      actual.actasEnMemoria[SESION].acta = nuevaActa;
      actual.evidencias.push(referencia('r2', `evidencias/${SESION}/nueva`, { _id: 'nueva', tipo: 'previa' }));
    }
  });
  await ejecutar();
  assert.equal(res.statusCode, 201);
  assert.ok(!estado.optimizadas.includes(nuevaPagina.publicId));
  assert.ok(!estado.borrados.some(({ file }) => file.publicId === nuevaPagina.publicId || file.publicId === nuevaActa.publicId));
  assert.deepEqual(estado.actasEnMemoria[SESION].imagenes, [nuevaPagina]);
  assert.equal(estado.actasEnMemoria[SESION].acta, nuevaActa);
  assert.equal(estado.evidencias[0]._id, 'nueva');
});

test('un fallo construyendo la respuesta no omite la limpieza de un informe ya guardado', async () => {
  const { ejecutar, estado, res } = prepararRuta('r2', { falloRespuesta: true });
  await ejecutar();
  assert.equal(res.statusCode, 500);
  assert.equal(estado.borrados.length, 4);
  assert.equal(estado.evidencias.length, 0);
});

test('guardarInforme revierte solo el PDF subido si falla la persistencia en MongoDB', async () => {
  const subido = referencia('r2', 'informes/nuevo.pdf');
  const borrados = [];
  const service = loadModule('services/informeService.js', {
    '../models/informe': { create: async () => { throw new Error('MongoDB falló'); } },
    '../models/informeVersion': {},
    '../models/sesion': {},
    '../models/tienda': {},
    '../models/UsuarioUnico': {},
    './pdfInformeService': {},
    '../utils/objectStorage': {
      ...objectStorage,
      uploadBuffer: async () => subido,
      deleteObject: async (file, options) => { borrados.push({ file, options }); return true; }
    }
  });
  await assert.rejects(service.guardarInforme({
    title: 'informe de prueba', generatedBy: 'usuario-1', buffer: Buffer.from('%PDF-prueba')
  }), /MongoDB falló/);
  assert.deepEqual(borrados, [{ file: subido, options: { publicId: subido.publicId, resourceType: 'raw' } }]);
});
