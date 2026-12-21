/**
 * Servicio de verificación y caché de cobertura para Cargo Expreso Honduras.
 *
 * - Capa 1 (instantánea): lugares conocidos sin cobertura terrestre en Honduras
 *   (departamento de Gracias a Dios y sus municipios).
 * - Capa 2 (caché persistente): cada ciudad verificada contra el portal real
 *   de Cargo Expreso se guarda en storage/cobertura-cargo-cache.json para
 *   responder en 0 ms en las siguientes guías.
 */

const fs = require('fs');
const path = require('path');

const RUTA_CACHE = path.join(__dirname, '..', '..', 'storage', 'cobertura-cargo-cache.json');
const TTL_CACHE_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

// Departamento de Gracias a Dios y sus 6 municipios (sin cobertura terrestre regular de Cargo Expreso)
const SIN_COBERTURA_FIJA = [
  'gracias a dios',
  'puerto lempira',
  'brus laguna',
  'ahuas',
  'juan francisco bulnes',
  'ramon villeda morales',
  'wampusirpi',
  'la mosquitia',
  'mosquitia',
];

let cacheMemoria = null;

function normalizarClave(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cargarCache() {
  if (cacheMemoria) return cacheMemoria;
  try {
    if (fs.existsSync(RUTA_CACHE)) {
      const parsed = JSON.parse(fs.readFileSync(RUTA_CACHE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        cacheMemoria = parsed;
        return cacheMemoria;
      }
    }
  } catch (_) {
    // Si el archivo está corrupto, empezamos limpio
  }
  cacheMemoria = {};
  return cacheMemoria;
}

function guardarCache() {
  try {
    const dir = path.dirname(RUTA_CACHE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(RUTA_CACHE, JSON.stringify(cacheMemoria || {}, null, 2), 'utf8');
  } catch (_) {
    // No bloquear el flujo si no se puede escribir caché
  }
}

/**
 * Verifica cobertura de forma instantánea usando la lista fija + caché local.
 *
 * @param {string} ciudad
 * @returns {{ estado: 'con_cobertura'|'sin_cobertura'|'desconocido', coincidencia?: string, motivo?: string }}
 */
function verificarCoberturaLocal(ciudad) {
  const clave = normalizarClave(ciudad);
  if (!clave) {
    return { estado: 'desconocido' };
  }

  for (const zona of SIN_COBERTURA_FIJA) {
    if (clave === zona || clave.includes(zona)) {
      return {
        estado: 'sin_cobertura',
        motivo: `Cargo Expreso no tiene cobertura terrestre en "${ciudad}" (Gracias a Dios / La Mosquitia).`,
      };
    }
  }

  const cache = cargarCache();
  const entrada = cache[clave];
  if (entrada && typeof entrada.actualizadoEn === 'number') {
    if (Date.now() - entrada.actualizadoEn <= TTL_CACHE_MS) {
      if (entrada.tieneCobertura) {
        return {
          estado: 'con_cobertura',
          coincidencia: entrada.coincidencia || ciudad,
        };
      }
      return {
        estado: 'sin_cobertura',
        motivo: `Cargo Expreso no tiene cobertura en "${ciudad}".`,
      };
    }
  }

  return { estado: 'desconocido' };
}

/**
 * Guarda en caché el resultado real obtenido del portal de Cargo Expreso.
 *
 * @param {string} ciudad
 * @param {boolean} tieneCobertura
 * @param {string} [coincidencia]
 */
function registrarCobertura(ciudad, tieneCobertura, coincidencia = '') {
  const clave = normalizarClave(ciudad);
  if (!clave) return;

  const cache = cargarCache();
  cache[clave] = {
    tieneCobertura: Boolean(tieneCobertura),
    coincidencia: String(coincidencia || '').trim(),
    actualizadoEn: Date.now(),
  };
  guardarCache();
}

module.exports = {
  verificarCoberturaLocal,
  registrarCobertura,
};
