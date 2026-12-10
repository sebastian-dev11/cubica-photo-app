// Compatibilidad con el comando anterior. Ahora admite Cloudinary y Cloudflare R2.
const limpieza = require('./limpiarAlmacenamiento');

if (require.main === module) limpieza.main();

module.exports = limpieza;
