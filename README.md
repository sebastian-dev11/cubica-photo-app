Cubica PhotApp – Backend
Cubica PhotApp es una aplicación backend diseñada para gestionar sesiones fotográficas técnicas, subir imágenes clasificadas como "previas" y "posteriores", generar informes PDF con evidencia visual, y asociar cada sesión a una tienda física. Está construida con Node.js, Express y MongoDB. Admite Cloudinary para archivos heredados y Cloudflare R2 para archivos nuevos; utiliza PDFKit para generar documentos.

Características principales
- Autenticación con usuario único y contraseña cifrada.
- Subida temporal de imágenes y actas a Cloudflare R2 o Cloudinary.
- Asociación de sesiones a tiendas físicas (nombre, ciudad, departamento).
- Generación de informes técnicos en PDF con imágenes emparejadas y observaciones.
- Fusión opcional de actas técnicas en PDF con el informe principal.
- Escaneo de actas estilo CamScanner: detección de esquinas, corrección de perspectiva, filtros de color y PDF multipágina.
- Limpieza de evidencias y actas tras guardar correctamente el informe.
- Almacenamiento privado de PDFs finales en Cloudflare R2, con enlaces de vista previa firmados.

 Estructura del proyecto
├── app.js                  # Configuración principal del servidor
├── db.js                   # Conexión a MongoDB
├── models/                 # Esquemas de Mongoose
│   ├── actaDocumento.js
│   ├── imagen.js
│   ├── informe.js
│   ├── informeVersion.js
│   ├── sesion.js
│   ├── tienda.js
│   └── UsuarioUnico.js
├── routes/                 # Rutas HTTP
│   ├── auth.js
│   ├── imagenes.js
│   ├── pdf.js
│   ├── acta.js
│   └── tiendas.js
├── utils/                  # Utilidades compartidas
│   ├── actaScanner.js
│   ├── cloudinary.js
│   ├── objectStorage.js
│   └── pdfPreview.js
├── docs/                   # Documentación adicional
│   └── ESCANER_ACTAS.md
├── uploads/                # Carpeta temporal para archivos locales
├── .env                    # Variables de entorno
└── package.json            # Dependencias y scripts

Modelos
Esta aplicación utiliza esquemas de Mongoose para estructurar los datos relacionados con usuarios, tiendas, sesiones e imágenes. Cada modelo está diseñado para facilitar la validación, la organización y el procesamiento eficiente de los datos en MongoDB.

Imagen
Representa los metadatos de cada imagen subida, incluyendo normalización del nombre, agrupación por tipo (previa o posterior), y observaciones.
Estructura:
const imagenSchema = new mongoose.Schema({
  nombreOriginal: String,
  nombreArchivoOriginal: String,
  url: String,
  sesionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session' },
  tipo: String, // previa o posterior
  ubicacion: String,
  observacion: String,
  fechaSubida: { type: Date, default: Date.now }
});


Campos clave:
| Campo | Tipo | Descripción | 
| nombreOriginal | String | Nombre normalizado del archivo (minúsculas, sin espacios). | 
| url | String | Referencia del archivo en su proveedor (`r2://…` para R2; URL para Cloudinary heredado). |
| tipo | String | "previa" o "posterior", usado para agrupar en PDF. | 
| ubicacion | String | Información contextual de la imagen. | 
| observacion | String | Comentario opcional. | 
| fechaSubida | Date | Marca temporal para ordenar en informes. | 



Tienda
Modelo para registrar ubicación física relacionada a una sesión. Se utiliza para contextualizar informes técnicos en PDF.
Estructura:
const tiendaSchema = new mongoose.Schema({
  nombre: { type: String, required: true },
  departamento: { type: String, required: true },
  ciudad: { type: String, required: true }
});


Campos clave:
| Campo | Tipo | Requerido | Descripción | 
| nombre | String |  Nombre de la tienda. | 
| departamento | String | Departamento o región administrativa. | 
| ciudad | String |  Ciudad donde se ubica la tienda. | 



UsuarioUnico
Modelo de autenticación para acceso restringido a un único usuario. Pensado para entornos sin gestión de múltiples cuentas.
Estructura:
const usuarioSchema = new mongoose.Schema({
  usuario: { type: String, required: true },
  contraseña: { type: String, required: true }
});


Campos clave:
| Campo | Tipo | Requerido | Descripción | 
| usuario | String | Identificador del usuario (ej: "admin"). | 
| contraseña | String | Contraseña cifrada. | 


Seguridad
Se recomienda usar bcrypt para guardar contraseñas cifradas. Aunque el modelo permite texto plano, no es seguro para producción.



Rutas
El backend expone múltiples endpoints RESTful para autenticación, subida de imágenes, generación de informes PDF, gestión de tiendas y carga de actas técnicas. Todas las rutas están organizadas en archivos separados dentro de la carpeta routes/.

POST /auth/login
Autentica al usuario único registrado en el sistema.
Request
{
  "usuario": "<usuario>",
  "contraseña": "<contraseña>"
}


Response (éxito)
{
  "mensaje": "Acceso concedido",
  "nombre": "admin"
}


Seguridad
- Utiliza bcryptjs para comparar contraseñas cifradas.
- Genera un JWT HS256 y una sesión persistente en MongoDB.
- Responde con un mensaje genérico para credenciales incorrectas.
- Aplica límite de intentos por IP/usuario (configurable con `LOGIN_MAX_ATTEMPTS` y `LOGIN_WINDOW_MS`).

POST /imagenes/subir
Sube una imagen clasificada como previa o posterior, asociada a una sesión y ubicación.
Campos (form-data)
| Campo | Tipo | Requerido | Descripción | 
| imagen | File | Archivo .jpg, .jpeg, .png. | 
| sesionId | String | ID de la sesión. | 
| tipo | String | "previa" o "posterior". | 
| ubicacion | String | Ubicación descriptiva. | 
| observacion | String | ❌ | Comentario opcional. | 


Proceso
- Validación de campos.
- Subida al proveedor indicado por `STORAGE_PROVIDER`.
- Normalización del nombre.
- Registro en MongoDB.
- Eliminación del archivo temporal.

GET /pdf/generar/:sesionId
Genera un informe técnico en PDF con imágenes emparejadas y observaciones. Puede incluir un acta técnica si fue cargada previamente.
Parámetros
| Parámetro | Tipo | Requerido | Descripción | 
| sesionId | String | ✅ID de la sesión. | 
| tiendaId | String | ❌ | ID de la tienda para mostrar ubicación detallada. | 
| ubicacion | String | ❌ | Texto alternativo si no se proporciona tiendaId. | 


Proceso
- Descarga de imágenes desde R2 o Cloudinary y optimización con `sharp`.
- Emparejamiento previa / posterior.
- Renderizado con PDFKit.
- Fusión con acta técnica (si existe).
- Solo si todas las evidencias se procesan y el PDF se guarda: limpieza de archivos temporales y registros.

Si las cantidades de fotos previas y posteriores son distintas (o falta uno de los tipos), la ruta responde **HTTP 422**, antes de descargar fotos o comenzar el PDF. No genera un informe ni elimina fotos o actas. La condición es que ambas cantidades sean iguales y haya al menos una foto de cada tipo, no que el total sea par.

Con `?format=json` o `Accept: application/json`, el cliente recibe, por ejemplo:

```json
{
  "ok": false,
  "code": "CANTIDAD_FOTOS_INVALIDA",
  "error": "No se puede generar el PDF porque debe haber la misma cantidad de fotos previas y posteriores. Fotos previas: 6. Fotos posteriores: 4. Agrega 2 fotos en Posteriores o retira 2 de Previas para igualar las cantidades. No se ha generado ningún informe; tus fotos y el acta se conservan.",
  "previas": 6,
  "posteriores": 4
}
```

La interfaz debe mostrar el campo `error` y permitir corregir las fotos. Un 422 con este código es un rechazo de validación, no un resultado incierto: no debe iniciar consultas de resultado ni mostrar el mensaje genérico de error/404. La descarga directa sin JSON recibe el mismo mensaje como texto, también con estado 422.

POST /acta/subir
Sube una o varias fotos de acta **tal cual se cargan** (sin recorte ni filtros) y opcionalmente un PDF de acta. La referencia completa está en [docs/ESCANER_ACTAS.md](docs/ESCANER_ACTAS.md).
Campos (form-data)
| Campo | Tipo | Requerido | Descripción | 
| acta | File | ❌ | PDF de acta existente. |
| imagenes | File[] | ❌* | Hasta 20 fotos del acta. |
| sesionId | String | ✅ | ID de la sesión. |

Los campos `scanMode`, `crop` y `quad`/`quads` se ignoran en esta ruta: las imágenes se guardan completas y en su formato original.


\* Se requiere al menos `acta` o `imagenes`.


Proceso
- Subida temporal de las imágenes originales al proveedor configurado.
- Persistencia en MongoDB (`actasdocumentos`) con copia en memoria.
- Eliminación tras guardar correctamente el PDF final del informe.

También disponibles:
- `POST /acta/detectar`: devuelve las 4 esquinas del documento (informativo).
- `POST /acta/procesar`: vista previa opcional; por defecto devuelve la imagen completa y solo aplica filtros/recorte si se piden explícitamente. Su resultado no se guarda.
- `POST /acta/:sesionId/pagina`: agrega una página original.
- `GET /acta/:sesionId`: consulta las páginas del acta.
- `GET /acta/:sesionId/pdf`: genera el PDF multipágina del acta.
- `PATCH /acta/:sesionId/orden`: reordena las páginas.
- `DELETE /acta/:sesionId/item`: elimina una página.
- `DELETE /acta/:sesionId`: elimina el acta completa.

GET /tiendas
Devuelve todas las tiendas registradas en la base de datos.
Response
[
  {
    "_id": "64f1c9e8...",
    "nombre": "Tienda 123",
    "departamento": "Cundinamarca",
    "ciudad": "Bogotá"
  }
]


Uso
- Para vincular sesiones con ubicación geográfica.
- Para mostrar encabezado en informes PDF.
  
Utilidades
El proyecto incluye módulos auxiliares para configurar servicios externos y establecer la conexión con la base de datos. Estas utilidades permiten centralizar la lógica de infraestructura y mantener el código modular.

utils/cloudinary.js
Configura Cloudinary para conservar el acceso a archivos heredados y permitir usarlo como proveedor alternativo.
Configuración
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});


Variables requeridas
| Variable | Descripción | 
| CLOUDINARY_CLOUD_NAME | Nombre de la cuenta en Cloudinary. | 
| CLOUDINARY_API_KEY | Clave pública para autenticación. | 
| CLOUDINARY_API_SECRET | Clave privada para operaciones seguras. | 


Uso en el proyecto
- Lectura y eliminación de archivos antiguos de Cloudinary.

utils/objectStorage.js
Selecciona el proveedor de nuevas subidas y centraliza carga, descarga, enlaces temporales, optimización y eliminación para R2/Cloudinary.

db.js
Establece la conexión con MongoDB usando Mongoose. Detiene el servidor si la conexión falla.
Configuración
mongoose.connect(process.env.MONGO_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true
})
.then(() => console.log('Conectado a MongoDB'))
.catch(err => {
  console.error('Error de conexión a MongoDB:', err.message);
  process.exit(1);
});


Variable requerida
| Variable | Descripción | 
| MONGO_URI | URI de conexión a la base de datos MongoDB. | 


Consideraciones
- Se recomienda restringir la URI por IP en producción.
- El uso de process.exit(1) evita que el servidor corra sin base de datos activa.


Archivo principal: app.js
Este archivo configura y lanza el servidor Express, integrando rutas, middlewares, conexión a MongoDB y variables de entorno. Es el punto de entrada de la aplicación.

Configuración general
require('dotenv').config();
const express = require('express');
const mongoose = require('./db');
const cors = require('cors');


- Carga de variables desde .env.
- Conexión a MongoDB mediante db.js.
- Activación de CORS para permitir solicitudes externas.

Middlewares globales
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));


- cors() habilita solicitudes cross-origin.
- express.json() permite recibir cuerpos JSON.
- express.urlencoded() permite recibir formularios codificados.

Rutas integradas
app.use('/auth', authRoutes);
app.use('/login', authRoutes);
app.use('/crear', authRoutes);
app.use('/imagenes', imagenRoutes);
app.use('/pdf', pdfRoutes);
app.use('/acta', actaRoutes);
app.use('/tiendas', tiendasRoutes);


| Ruta base | Archivo de origen | Propósito | 
| /auth | routes/auth.js | Autenticación de usuario único. | 
| /login | routes/auth.js | Alias para autenticación. | 
| /crear | routes/auth.js | (Reservado para futuras extensiones). | 
| /imagenes | routes/imagenes.js | Subida y registro de imágenes. | 
| /pdf | routes/pdf.js | Generación de informes técnicos en PDF. | 
| /acta | routes/acta.js | Subida temporal de actas técnicas en PDF. | 
| /tiendas | routes/tiendas.js | Consulta de tiendas registradas. | 



Puerto de ejecución
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor corriendo en puerto ${PORT}`);
});


- El puerto puede configurarse desde .env.
- Por defecto se usa 3000.

Consideraciones técnicas
- Las rutas /login y /crear apuntan al mismo controlador que /auth; pueden consolidarse o especializarse según el flujo deseado.
- Las rutas de imágenes, PDF, actas, informes, tiendas y usuarios requieren autenticación.
- Existe un manejador global de errores que no expone stack traces al cliente.

Instalación y dependencias
Este proyecto utiliza Node.js y npm para gestionar sus dependencias. A continuación se detallan los pasos para instalarlo y las librerías clave que lo componen.

Instalación
- Clona el repositorio:
git clone https://github.com/tu-usuario/cubica-photo-app.git
cd cubica-photo-app


- Instala las dependencias:
npm install


- Crea un archivo .env con las siguientes variables:
PORT=3000
MONGO_URI=tu_uri_de_mongodb
CLOUDINARY_CLOUD_NAME=tu_nombre_cloudinary
CLOUDINARY_API_KEY=tu_api_key
CLOUDINARY_API_SECRET=tu_api_secret
STORAGE_PROVIDER=r2
R2_ACCOUNT_ID=tu_account_id
R2_BUCKET_NAME=nombre-del-bucket
R2_ACCESS_KEY_ID=tu_access_key
R2_SECRET_ACCESS_KEY=tu_secret_key
R2_REGION=auto
R2_SIGNED_URL_TTL_SECONDS=86400

`R2_ENDPOINT` es opcional; por defecto se construye con `R2_ACCOUNT_ID`. Conserva las variables de Cloudinary mientras existan informes antiguos allí. Para volver temporalmente al proveedor anterior, configura `STORAGE_PROVIDER=cloudinary`.

Los archivos existentes no se migran automáticamente: se siguen leyendo desde Cloudinary. Las subidas nuevas usan el proveedor indicado en `STORAGE_PROVIDER`.

La aplicación elimina fotos y actas de R2 o Cloudinary solo después de guardar el informe final en la nube y en MongoDB. Si falta una pareja previa/posterior o falla el procesamiento/guardado, conserva los originales para reintentar. Si un borrado falla, hace hasta tres intentos y conserva su referencia en MongoDB. Las páginas y actas nuevas subidas durante la generación no se retiran del registro.

### Limpieza manual de huérfanos (Cloudflare R2 y Cloudinary)

Por defecto **solo simula** usando `STORAGE_PROVIDER`. Para revisar ambos proveedores:

```bash
npm run limpiar -- --proveedor=todos
# O solo uno:
npm run limpiar -- --proveedor=r2
npm run limpiar -- --proveedor=cloudinary
```

Revisa el archivo `limpieza-almacenamiento-*.json` antes de ejecutar una eliminación:

```bash
npm run limpiar -- --proveedor=r2 --ejecutar --confirmar=ELIMINAR
```

- Solo considera objetos **sin referencias** bajo `evidencias/` y `actas/`, con al menos 24 horas desde su última modificación. Ajusta `STORAGE_CLEANUP_MIN_AGE_HOURS` o `--min-antiguedad-horas=48` (mínimo: 1 hora). Una fecha desconocida impide el borrado.
- Nunca elimina objetos bajo `informes/`, ni recursos fuera de los prefijos temporales. Protege PDFs y fuentes referenciados por informes, versiones/snapshots, imágenes pendientes y actas pendientes.
- Conserva los logos conocidos. Puedes añadir IDs de Cloudinary a `CLOUDINARY_PROTECTED_PUBLIC_IDS` y claves exactas de R2 a `R2_PROTECTED_KEYS`, separados por comas.
- **No modifica MongoDB ni borra el historial de versiones.** A diferencia del script anterior, no vacía las referencias de todos los informes.
- Si MongoDB no se puede consultar o hay referencias no reconocibles, cancela la eliminación. Sin informes exige además `--permitir-sin-informes`.
- Reconsulta las referencias antes de borrar y reporta los errores de cada objeto. Un fallo parcial devuelve código de salida 1, aunque otros objetos se hayan eliminado; consulta el reporte antes de reintentar.
- Ejecuta la limpieza en una ventana sin subidas ni ediciones: la consulta de MongoDB y el borrado en la nube no forman una transacción.
- R2 requiere permisos de listado, lectura y eliminación en el bucket. Cloudinary solo necesita sus credenciales cuando se selecciona ese proveedor o se accede a archivos heredados. `--proveedor=todos` requiere ambos.

`node scripts/limpiarCloudinary.js` se mantiene como alias compatible; también admite `--proveedor=r2` y respeta `STORAGE_PROVIDER`.

Una regla de ciclo de vida de R2 no consulta MongoDB: **puede borrar archivos de sesiones pendientes o fuentes persistentes**. Si configuras una como respaldo, define una retención acorde con tu operación; nunca la apliques a `informes/`. Para preservar referencias pendientes, usa el script.

Pruebas locales (sin conexión a MongoDB ni borrados reales en la nube):

```bash
npm test
```


- Inicia el servidor:
npm start



Dependencias clave
| Paquete | Propósito | 
| express | Framework principal para el servidor HTTP. | 
| mongoose | ODM para MongoDB. | 
| dotenv | Carga de variables de entorno desde .env. | 
| cors | Permite solicitudes cross-origin. | 
| multer | Manejo de archivos en formularios (memoria y disco). | 
| cloudinary | Subida y eliminación de imágenes/PDFs en la nube. | 
| @aws-sdk/client-s3 | Acceso S3-compatible a Cloudflare R2. |
| @aws-sdk/s3-request-presigner | Enlaces temporales para leer objetos privados en R2. |
| axios | Descarga controlada de archivos heredados de Cloudinary. |
| pdfkit | Generación de PDFs personalizados. |
| sharp | Procesamiento de imágenes, detección de documento y filtros de escaneo. |
| pdf-merger-js | Fusión de múltiples PDFs. |
| bcryptjs | Cifrado y comparación de contraseñas. |
| jsonwebtoken | Gestión de tokens JWT HS256. |
| csv-parser | Lectura de archivos CSV en scripts de carga. |



Recomendaciones
- Usar bcryptjs de forma exclusiva; se eliminaron dependencias no utilizadas.
- Validar que las claves de Cloudinary y MongoDB estén protegidas en producción.
- No publicar reportes de limpieza: pueden contener public IDs y nombres de informes.

Variables de seguridad recomendadas
| Variable | Descripción |
| FRONTEND_URL | Origen del frontend permitido por CORS. |
| CORS_ORIGINS | Lista separada por comas de orígenes permitidos por CORS. |
| PUBLIC_BASE_URL | Base pública absoluta del backend para construir enlaces de vista previa. |
| JWT_SECRET | Secreto HS256 para firmar tokens; debe ser aleatorio y rotarse periódicamente. |
| PDF_PREVIEW_SECRET | Secreto estable para firmar enlaces permanentes de vista previa de PDF. |
| STORAGE_PROVIDER | Proveedor de nuevas subidas: `r2` o `cloudinary` (predeterminado: `cloudinary`). |
| R2_ACCOUNT_ID | Identificador de cuenta Cloudflare usado para construir el endpoint S3 de R2. |
| R2_ENDPOINT | Endpoint S3 de R2 opcional; normalmente se construye con `R2_ACCOUNT_ID`. |
| R2_BUCKET_NAME | Nombre del bucket privado. |
| R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY | Credenciales de API de R2 con permisos sobre el bucket. |
| R2_REGION | Región de compatibilidad S3; para R2 normalmente `auto`. |
| R2_SIGNED_URL_TTL_SECONDS | Vigencia de enlaces firmados para imágenes temporales (por defecto 86 400 s). |
| LOGIN_MAX_ATTEMPTS | Intentos de login permitidos por ventana (por defecto 20). |
| LOGIN_WINDOW_MS | Ventana de bloqueo de login en milisegundos (por defecto 15 min). |
| TRUST_PROXY | Número de proxies confiables para obtener la IP real del cliente. |

Notas de seguridad
- Si `FRONTEND_URL`/`CORS_ORIGINS` no están configurados, CORS queda permisivo y se emite una advertencia en arranque. Si contienen un origen inválido, el arranque falla en lugar de desactivar el control. Configúralos en producción.
- Si `TRUST_PROXY` no está configurado, se emite una advertencia: el throttle de login usará la IP del socket y HSTS no se derivará de `X-Forwarded-Proto`.
- Un usuario inactivo recibe el mismo mensaje genérico `Credenciales incorrectas` (401) para no revelar el estado de la cuenta.
- Los enlaces de vista previa no expiran: permanecen disponibles mientras exista el informe y su PDF en el almacenamiento. Mantén estable `PDF_PREVIEW_SECRET` (o el secreto de respaldo usado para firmarlos); cambiarlo invalida los enlaces existentes.
- El throttle de login y el estado de sesiones viven en memoria/MongoDB de una sola instancia; en despliegues multi-instancia usa un store compartido.
- Los PDFs nuevos de R2 se guardan en un bucket privado y se sirven mediante enlaces firmados permanentes de la aplicación. Cada apertura comprueba el informe y recupera el PDF desde R2. Los informes antiguos conservan sus URLs de Cloudinary mientras exista el recurso allí.
