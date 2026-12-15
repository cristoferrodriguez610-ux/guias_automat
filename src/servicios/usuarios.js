/**
 * Módulo de gestión de usuarios y contraseñas seguras (usuarios.json).
 *
 * Seguridad implementada:
 * - Las contraseñas NUNCA se guardan en texto plano: se cifran con scrypt + salt aleatorio.
 * - Cada persona tiene su propio usuario, rol ('admin' o 'usuario') y estado (activo/inactivo).
 * - Si usuarios.json todavía no existe, crea automáticamente la cuenta "admin"
 *   usando ADMIN_PASSWORD (o APP_PASSWORD) del archivo .env.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RUTA_USUARIOS = path.join(__dirname, '..', '..', 'usuarios.json');

/**
 * Genera un hash seguro usando scrypt con salt aleatorio de 16 bytes.
 */
function hashearContrasena(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verifica una contraseña en texto plano contra el hash almacenado usando tiempo constante.
 */
function verificarContrasena(password, hashGuardado) {
  if (!hashGuardado || !hashGuardado.includes(':')) return false;
  const [salt, hashOriginalHex] = hashGuardado.split(':');
  const hashRecibido = crypto.scryptSync(String(password), salt, 64);
  const hashOriginal = Buffer.from(hashOriginalHex, 'hex');
  if (hashRecibido.length !== hashOriginal.length) return false;
  return crypto.timingSafeEqual(hashRecibido, hashOriginal);
}

/**
 * Limpia y normaliza el nombre de usuario (solo minúsculas, letras, números, guion y guion bajo).
 */
function normalizarUsername(username) {
  return String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
}

/**
 * Lee todos los usuarios desde usuarios.json.
 * Si el archivo no existe, crea el usuario administrador inicial desde .env.
 */
function cargarUsuarios() {
  if (!fs.existsSync(RUTA_USUARIOS)) {
    const adminUser = normalizarUsername(process.env.ADMIN_USER || 'admin') || 'admin';
    const adminPass = process.env.ADMIN_PASSWORD || process.env.APP_PASSWORD || 'guias2026';

    const iniciales = [
      {
        username: adminUser,
        nombre: 'Administrador',
        rol: 'admin',
        activo: true,
        passwordHash: hashearContrasena(adminPass),
        creadoEn: new Date().toISOString(),
      },
    ];
    guardarUsuarios(iniciales);
    return iniciales;
  }

  try {
    const contenido = fs.readFileSync(RUTA_USUARIOS, 'utf-8').trim();
    if (!contenido) return [];
    const lista = JSON.parse(contenido);
    return Array.isArray(lista) ? lista : [];
  } catch (err) {
    console.error('Error al leer usuarios.json:', err.message);
    return [];
  }
}

function guardarUsuarios(lista) {
  fs.writeFileSync(RUTA_USUARIOS, JSON.stringify(lista, null, 2), 'utf-8');
}

/**
 * Devuelve una versión pública del usuario (SIN passwordHash) para enviar al navegador.
 */
function sanitizarUsuario(u) {
  return {
    username: u.username,
    nombre: u.nombre,
    rol: u.rol,
    activo: Boolean(u.activo),
    creadoEn: u.creadoEn,
  };
}

/**
 * Autentica a un usuario por username y password.
 * Devuelve el usuario sanitizado si es válido y está activo, o null si falla.
 */
function autenticarUsuario(username, password) {
  const userNorm = normalizarUsername(username);
  if (!userNorm || !password) return null;

  const usuarios = cargarUsuarios();
  const encontrado = usuarios.find((u) => u.username === userNorm);
  if (!encontrado || !encontrado.activo) return null;

  if (!verificarContrasena(password, encontrado.passwordHash)) {
    return null;
  }

  return sanitizarUsuario(encontrado);
}

/**
 * Comprueba si un usuario sigue existiendo y activo (útil en cada petición protegida).
 */
function obtenerUsuarioActivo(username) {
  const userNorm = normalizarUsername(username);
  const usuarios = cargarUsuarios();
  const encontrado = usuarios.find((u) => u.username === userNorm && u.activo);
  return encontrado ? sanitizarUsuario(encontrado) : null;
}

/**
 * Lista todos los usuarios sin exponer sus hashes de contraseña.
 */
function listarUsuarios() {
  return cargarUsuarios().map(sanitizarUsuario);
}

/**
 * Crea un nuevo usuario con su propia credencial.
 */
function crearUsuario({ username, nombre, password, rol = 'usuario' }) {
  const userNorm = normalizarUsername(username);
  if (userNorm.length < 3) {
    throw new Error('El usuario debe tener al menos 3 caracteres (letras, números, punto o guion).');
  }
  if (!password || String(password).length < 6) {
    throw new Error('La contraseña debe tener al menos 6 caracteres.');
  }

  const rolValido = rol === 'admin' ? 'admin' : 'usuario';
  const usuarios = cargarUsuarios();

  if (usuarios.some((u) => u.username === userNorm)) {
    throw new Error(`El usuario "${userNorm}" ya existe.`);
  }

  const nuevo = {
    username: userNorm,
    nombre: String(nombre || userNorm).trim(),
    rol: rolValido,
    activo: true,
    passwordHash: hashearContrasena(password),
    creadoEn: new Date().toISOString(),
  };

  usuarios.push(nuevo);
  guardarUsuarios(usuarios);
  return sanitizarUsuario(nuevo);
}

/**
 * Actualiza estado (activo/inactivo), nombre o contraseña de un usuario existente.
 */
function actualizarUsuario(username, cambios = {}) {
  const userNorm = normalizarUsername(username);
  const usuarios = cargarUsuarios();
  const idx = usuarios.findIndex((u) => u.username === userNorm);

  if (idx === -1) {
    throw new Error(`No se encontró el usuario "${userNorm}".`);
  }

  if (typeof cambios.activo === 'boolean') {
    // Evitamos desactivar al último administrador activo
    if (!cambios.activo && usuarios[idx].rol === 'admin') {
      const otrosAdmins = usuarios.filter(
        (u) => u.rol === 'admin' && u.activo && u.username !== userNorm
      );
      if (otrosAdmins.length === 0) {
        throw new Error('No puedes desactivar al único administrador activo.');
      }
    }
    usuarios[idx].activo = cambios.activo;
  }

  if (typeof cambios.nombre === 'string' && cambios.nombre.trim()) {
    usuarios[idx].nombre = cambios.nombre.trim();
  }

  if (typeof cambios.password === 'string' && cambios.password.length > 0) {
    if (cambios.password.length < 6) {
      throw new Error('La nueva contraseña debe tener al menos 6 caracteres.');
    }
    usuarios[idx].passwordHash = hashearContrasena(cambios.password);
  }

  guardarUsuarios(usuarios);
  return sanitizarUsuario(usuarios[idx]);
}

/**
 * Elimina un usuario (protegiendo al último administrador).
 */
function eliminarUsuario(username) {
  const userNorm = normalizarUsername(username);
  const usuarios = cargarUsuarios();
  const idx = usuarios.findIndex((u) => u.username === userNorm);

  if (idx === -1) {
    throw new Error(`No se encontró el usuario "${userNorm}".`);
  }

  if (usuarios[idx].rol === 'admin') {
    const otrosAdmins = usuarios.filter((u) => u.rol === 'admin' && u.username !== userNorm);
    if (otrosAdmins.length === 0) {
      throw new Error('No puedes eliminar al único administrador.');
    }
  }

  usuarios.splice(idx, 1);
  guardarUsuarios(usuarios);
  return true;
}

module.exports = {
  RUTA_USUARIOS,
  cargarUsuarios,
  autenticarUsuario,
  obtenerUsuarioActivo,
  listarUsuarios,
  crearUsuario,
  actualizarUsuario,
  eliminarUsuario,
  normalizarUsername,
};
