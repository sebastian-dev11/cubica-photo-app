const test = require('node:test');
const assert = require('node:assert/strict');
const sdk = require('@aws-sdk/client-s3');
const loadModule = require('./helpers/loadModule.cjs');

function storageConMocks({ send = async () => ({}), cloudinary = {}, env = {} } = {}) {
  const llamadas = [];
  let cargasCloudinary = 0;
  class S3Client {
    async send(command) {
      llamadas.push(command);
      return send(command);
    }
  }
  const mocks = {
    '@aws-sdk/client-s3': { ...sdk, S3Client }
  };
  Object.defineProperty(mocks, './cloudinary', {
    get() { cargasCloudinary++; return cloudinary; }
  });
  const storage = loadModule('utils/objectStorage.js', mocks, {
    process: {
      env: {
        STORAGE_PROVIDER: 'r2',
        R2_ACCOUNT_ID: 'test-account',
        R2_BUCKET_NAME: 'test-bucket',
        R2_ACCESS_KEY_ID: 'test-key',
        R2_SECRET_ACCESS_KEY: 'test-secret',
        ...env
      }
    }
  });
  return { storage, llamadas, cargasCloudinary: () => cargasCloudinary };
}

test('R2 elimina fotos y actas sin cargar credenciales de Cloudinary', async () => {
  const { storage, llamadas, cargasCloudinary } = storageConMocks();
  for (const key of ['evidencias/sesion/foto.jpg', 'actas/sesion/acta.pdf', 'actas/sesion/imagenes/1.jpg']) {
    assert.equal(await storage.deleteObject({ url: `r2://${key}` }), true);
  }
  assert.equal(cargasCloudinary(), 0);
  assert.ok(llamadas.every((command) => command instanceof sdk.DeleteObjectCommand));
  assert.deepEqual(llamadas.map((command) => command.input.Bucket), Array(3).fill('test-bucket'));
});

test('Cloudinary conserva la eliminación heredada y acepta not found', async () => {
  const llamadas = [];
  const { storage } = storageConMocks({
    cloudinary: {
      uploader: {
        destroy: async (id, options) => {
          llamadas.push({ id, options });
          return { result: id.endsWith('.pdf') ? 'not found' : 'ok' };
        }
      }
    }
  });
  assert.equal(await storage.deleteObject({
    url: 'https://res.cloudinary.com/demo/image/upload/v123/evidencias/sesion/foto.jpg'
  }, { resourceType: 'image' }), true);
  assert.equal(await storage.deleteObject({
    public_id: 'actas/sesion/acta.pdf'
  }, { resourceType: 'raw' }), true);
  assert.deepEqual(llamadas, [
    { id: 'evidencias/sesion/foto', options: { resource_type: 'image', invalidate: true } },
    { id: 'actas/sesion/acta.pdf', options: { resource_type: 'raw', invalidate: true } }
  ]);
});

test('el listado R2 recorre todas las páginas y conserva claves y fechas', async () => {
  const fecha = new Date('2026-11-01T00:00:00Z');
  const { storage, llamadas } = storageConMocks({
    send: async (command) => command.input.ContinuationToken
      ? { Contents: [{ Key: 'informes/final.pdf', Size: 50, LastModified: fecha }] }
      : {
          Contents: [{ Key: 'evidencias/sesion/1.jpg', Size: 25, LastModified: fecha }],
          IsTruncated: true,
          NextContinuationToken: 'pagina-2'
        }
  });
  const files = await storage.listObjects();
  assert.equal(files.length, 2);
  assert.equal(files[0].lastModified, fecha);
  assert.equal(files[1].storageKey, 'informes/final.pdf');
  assert.ok(llamadas.every((command) => command instanceof sdk.ListObjectsV2Command));
  assert.equal(llamadas[1].input.ContinuationToken, 'pagina-2');
});

test('un listado R2 truncado sin cursor cancela en vez de usar un inventario incompleto', async () => {
  const { storage } = storageConMocks({ send: async () => ({ IsTruncated: true }) });
  await assert.rejects(storage.listObjects(), /cursor válido/);
});

test('Cloudinary pagina image y raw, y considera la fecha de sobrescritura', async () => {
  const llamadas = [];
  const { storage } = storageConMocks({
    cloudinary: {
      api: {
        resources: async (options) => {
          llamadas.push(options);
          return {
            resources: [{
              public_id: `${options.resource_type}/${options.next_cursor || 'primera'}`,
              created_at: '2020-01-01T00:00:00Z',
              version: Date.parse('2026-11-23T00:00:00Z') / 1000
            }],
            next_cursor: !options.next_cursor ? 'segunda' : undefined
          };
        }
      }
    }
  });
  const files = await storage.listObjects({ provider: 'cloudinary' });
  assert.equal(files.length, 4);
  assert.equal(llamadas.length, 4);
  assert.ok(files.every((file) => file.lastModified === '2026-11-23T00:00:00.000Z'));
  assert.deepEqual(new Set(files.map((file) => file.resourceType)), new Set(['image', 'raw']));
});

test('R2 divide los lotes a 1000 y no confunde un error parcial con éxito', async () => {
  const files = Array.from({ length: 1002 }, (_, i) => ({
    storageProvider: 'r2', storageKey: `actas/sesion/${i}.jpg`
  }));
  const { storage, llamadas } = storageConMocks({
    send: async (command) => ({
      Deleted: command.input.Delete.Objects.filter(({ Key }) => Key !== files[0].storageKey),
      Errors: command.input.Delete.Objects.some(({ Key }) => Key === files[0].storageKey)
        ? [{ Key: files[0].storageKey, Code: 'AccessDenied' }]
        : []
    })
  });
  const resultados = await storage.deleteObjects(files);
  assert.deepEqual(llamadas.map((command) => command.input.Delete.Objects.length), [1000, 2]);
  assert.ok(llamadas.every((command) => command instanceof sdk.DeleteObjectsCommand));
  assert.equal(resultados.filter((item) => item.ok).length, 1001);
  assert.equal(resultados[0].ok, false);
  assert.equal(resultados[0].error, 'AccessDenied');
});

test('Cloudinary divide a 100 y trata respuestas faltantes o parciales como errores', async () => {
  const llamadas = [];
  const { storage } = storageConMocks({
    cloudinary: {
      api: {
        delete_resources: async (ids, options) => {
          llamadas.push({ ids, options });
          return {
            deleted: Object.fromEntries(ids.filter((id) => !id.endsWith('/0')).map((id) => [id, 'deleted'])),
            partial: true
          };
        }
      }
    }
  });
  const files = Array.from({ length: 102 }, (_, i) => ({
    storageProvider: 'cloudinary', publicId: `evidencias/sesion/${i}`, resourceType: 'image'
  }));
  files.push({ storageProvider: 'cloudinary', publicId: 'actas/sesion/acta.pdf', resourceType: 'raw' });
  const resultados = await storage.deleteObjects(files, { provider: 'cloudinary' });
  assert.deepEqual(llamadas.map(({ ids }) => ids.length), [100, 2, 1]);
  assert.equal(llamadas[2].options.resource_type, 'raw');
  assert.equal(resultados[0].ok, false);
  assert.equal(resultados.filter((item) => item.ok).length, 102);
});

test('un fallo de red queda registrado por objeto y no mezcla proveedores', async () => {
  const { storage, llamadas } = storageConMocks({
    send: async () => { throw new Error('sin conexión'); }
  });
  const resultados = await storage.deleteObjects([{ storageProvider: 'r2', storageKey: 'actas/sesion/1.jpg' }]);
  assert.equal(resultados[0].ok, false);
  assert.equal(resultados[0].error, 'sin conexión');
  await assert.rejects(storage.deleteObjects([
    { storageProvider: 'cloudinary', publicId: 'actas/sesion/1', resourceType: 'image' }
  ]), /otro proveedor/);
  assert.equal(llamadas.length, 1);
});
