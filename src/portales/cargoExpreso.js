/**
 * Módulo de automatización con Playwright para el portal de Cargo Expreso (Honduras).
 *
 * URL oficial: https://portal.cargo-expreso.com/
 *
 * Aislamiento y seguridad multi-usuario:
 * - Cada usuario de la app tiene su propio BrowserContext aislado en Playwright
 *   (cookies, sesión del portal y bloqueo independientes).
 * - Las capturas y los PDFs descargados se guardan en carpetas privadas por usuario
 *   fuera de /public (storage/capturas/<usuario>/ y storage/guias/<usuario>/),
 *   y solo se sirven mediante rutas protegidas por sesión.
 * - Las sesiones inactivas se cierran automáticamente tras 15 minutos, y de inmediato al cerrar sesión.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const {
  verificarCoberturaLocal,
  registrarCobertura,
} = require('../servicios/coberturaCargoExpreso');

const URL_PORTAL = 'https://portal.cargo-expreso.com/';
const DIR_STORAGE = path.join(__dirname, '..', '..', 'storage');
const DIR_CAPTURAS_BASE = path.join(DIR_STORAGE, 'capturas');
const DIR_GUIAS_BASE = path.join(DIR_STORAGE, 'guias');
const TIEMPO_INACTIVIDAD_MS = 60 * 60 * 1000; // 60 minutos
const MAX_PESTANAS_POR_USUARIO = Math.max(1, Math.min(3, Number(process.env.CARGO_CONCURRENCIA) || 2));

const RECURSOS_BLOQUEADOS = new Set(['image', 'media', 'font']);
const DOMINIOS_BLOQUEADOS = [
  'maps.googleapis.com',
  'maps.gstatic.com',
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'facebook.net',
  'hotjar.com',
];

// Un solo proceso Chromium compartido, pero con BrowserContext 100% aislado por usuario
let browserCompartido = null;
const sesionesPorUsuario = new Map();

function asegurarCarpeta(ruta) {
  if (!fs.existsSync(ruta)) {
    fs.mkdirSync(ruta, { recursive: true });
  }
}

function limpiarOwnerKey(ownerKey) {
  const limpio = String(ownerKey || 'anonimo')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
  return limpio || 'anonimo';
}

function limpiarMensajeError(mensaje) {
  return String(mensaje || 'Error inesperado en Cargo Expreso.')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .trim();
}

function normalizarTextoComparacion(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function convertirKgALibras(pesoKg) {
  const num = Number(pesoKg);
  if (!Number.isFinite(num) || num <= 1) return 1;
  return Math.max(1, Math.ceil(num * 2.20462));
}

function limpiarTelefono8Digitos(telefono) {
  let digitos = String(telefono || '').replace(/\D/g, '');
  if (digitos.length === 11 && digitos.startsWith('504')) {
    digitos = digitos.slice(3);
  }
  return digitos;
}

function detectarExtensionArchivo(rutaTemporal) {
  try {
    const fd = fs.openSync(rutaTemporal, 'r');
    const cabecera = Buffer.alloc(8);
    fs.readSync(fd, cabecera, 0, 8, 0);
    fs.closeSync(fd);

    if (cabecera.slice(0, 4).toString('ascii') === '%PDF') return '.pdf';
    if (
      cabecera[0] === 0x89 &&
      cabecera[1] === 0x50 &&
      cabecera[2] === 0x4e &&
      cabecera[3] === 0x47
    ) {
      return '.png';
    }
    if (cabecera[0] === 0xff && cabecera[1] === 0xd8 && cabecera[2] === 0xff) {
      return '.jpg';
    }
  } catch (_) {
    // Usar .pdf por defecto
  }
  return '.pdf';
}

async function guardarCapturaPrivada(page, ownerKey, prefijo) {
  const carpetaUsuario = path.join(DIR_CAPTURAS_BASE, limpiarOwnerKey(ownerKey));
  asegurarCarpeta(carpetaUsuario);
  const nombreArchivo = `${prefijo}-${Date.now()}.png`;
  const rutaCompleta = path.join(carpetaUsuario, nombreArchivo);
  await page.screenshot({ path: rutaCompleta, fullPage: true });
  return `/api/archivos/capturas/${nombreArchivo}`;
}

async function obtenerBrowserCompartido() {
  if (browserCompartido && browserCompartido.isConnected()) {
    return browserCompartido;
  }
  browserCompartido = await chromium.launch({
    headless: String(process.env.PLAYWRIGHT_HEADLESS ?? 'true').toLowerCase() !== 'false',
    args: [
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--no-first-run',
    ],
  });
  return browserCompartido;
}

async function configurarBloqueoRecursos(context) {
  await context.route('**/*', (route) => {
    const req = route.request();
    const tipo = req.resourceType();
    if (RECURSOS_BLOQUEADOS.has(tipo)) {
      return route.abort();
    }
    const url = req.url();
    if (DOMINIOS_BLOQUEADOS.some((dominio) => url.includes(dominio))) {
      return route.abort();
    }
    return route.continue();
  });
}

async function abrirFormularioNuevoEnvio(page, pestana) {
  const formPoblado = page.locator('#pobladoDestinatarioId');
  const btnNuevoEnvio = page.getByRole('button', { name: 'Nuevo Envio' });

  if (!(await btnNuevoEnvio.isVisible().catch(() => false))) {
    const menuPrincipal = page.getByText('PRINCIPAL', { exact: true }).first();
    if (await menuPrincipal.isVisible().catch(() => false)) {
      await menuPrincipal.click();
      await btnNuevoEnvio.waitFor({ state: 'visible', timeout: 10000 });
    } else {
      return false;
    }
  }

  await btnNuevoEnvio.click();
  await formPoblado.waitFor({ state: 'visible', timeout: 15000 });
  if (pestana) {
    pestana.formularioLimpio = true;
  }
  return true;
}

function prepararPestanaEnSegundoPlano(pestana) {
  if (
    !pestana ||
    pestana.ocupada ||
    pestana.promesaPreparacion ||
    !pestana.page ||
    pestana.page.isClosed()
  ) {
    return;
  }

  const promesa = (async () => {
    try {
      await abrirFormularioNuevoEnvio(pestana.page, pestana);
    } catch (_) {
      pestana.formularioLimpio = false;
    }
  })();

  pestana.promesaPreparacion = promesa;
  promesa.finally(() => {
    if (pestana.promesaPreparacion === promesa) {
      pestana.promesaPreparacion = null;
    }
  });
}

function prepararSiguienteEnvioEnSegundoPlano(ownerKey) {
  const key = limpiarOwnerKey(ownerKey);
  const sesion = sesionesPorUsuario.get(key);
  if (!sesion || !Array.isArray(sesion.pestanas)) return;
  for (const pestana of sesion.pestanas) {
    if (!pestana.ocupada && !pestana.formularioLimpio) {
      prepararPestanaEnSegundoPlano(pestana);
    }
  }
}

async function crearPestanaAdicional(sesion) {
  const page = await sesion.context.newPage();
  page.setDefaultTimeout(25000);
  await page.goto(URL_PORTAL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const btnNuevoEnvio = page.getByRole('button', { name: 'Nuevo Envio' });
  await btnNuevoEnvio.waitFor({ state: 'visible', timeout: 30000 });
  const pestana = {
    page,
    ocupada: false,
    formularioLimpio: false,
    promesaPreparacion: null,
  };
  sesion.pestanas.push(pestana);
  return pestana;
}

async function adquirirPestana(ownerKey, usuarioPortal, clavePortal) {
  const key = limpiarOwnerKey(ownerKey);
  await obtenerPaginaAutenticada(key, usuarioPortal, clavePortal);
  const sesion = sesionesPorUsuario.get(key);
  if (!sesion || !sesion.context) {
    throw new Error('No se pudo obtener la sesión de Cargo Expreso.');
  }

  // Limpiamos pestañas cerradas inesperadamente
  sesion.pestanas = (sesion.pestanas || []).filter((p) => p.page && !p.page.isClosed());

  // 1. Buscar una pestaña libre (preferimos una que ya tenga el formulario limpio abierto)
  let libre =
    sesion.pestanas.find((p) => !p.ocupada && p.formularioLimpio) ||
    sesion.pestanas.find((p) => !p.ocupada);

  // 2. Si todas están ocupadas y podemos abrir otra pestaña en el mismo BrowserContext, abrirla
  if (!libre && sesion.pestanas.length < MAX_PESTANAS_POR_USUARIO) {
    libre = await crearPestanaAdicional(sesion);
  }

  // 3. Si ya llegamos al límite de pestañas simultáneas, esperar en cola FIFO hasta que se libere una
  if (!libre) {
    libre = await new Promise((resolve) => {
      sesion.esperaPestana.push(resolve);
    });
  }

  libre.ocupada = true;
  if (libre.promesaPreparacion) {
    await libre.promesaPreparacion.catch(() => {});
  }
  return { sesion, pestana: libre };
}

function liberarPestana(ownerKey, sesion, pestana) {
  if (!sesion || !pestana) return;
  programarLimpiezaInactividad(ownerKey);

  if (sesion.esperaPestana && sesion.esperaPestana.length > 0 && pestana.page && !pestana.page.isClosed()) {
    const siguienteResolve = sesion.esperaPestana.shift();
    pestana.ocupada = true;
    siguienteResolve(pestana);
    return;
  }

  pestana.ocupada = false;
  prepararPestanaEnSegundoPlano(pestana);
}

function programarLimpiezaInactividad(ownerKey) {
  const sesion = sesionesPorUsuario.get(ownerKey);
  if (!sesion) return;
  if (sesion.timerInactividad) {
    clearTimeout(sesion.timerInactividad);
  }
  sesion.timerInactividad = setTimeout(() => {
    cerrarSesionUsuario(ownerKey).catch(() => {});
  }, TIEMPO_INACTIVIDAD_MS);
}

/**
 * Cierra únicamente el BrowserContext aislado de un usuario específico.
 */
async function cerrarSesionUsuario(ownerKey) {
  const key = limpiarOwnerKey(ownerKey);
  const sesion = sesionesPorUsuario.get(key);
  if (!sesion) return;

  if (sesion.timerInactividad) {
    clearTimeout(sesion.timerInactividad);
  }
  sesionesPorUsuario.delete(key);

  try {
    if (sesion.context) {
      await sesion.context.close();
    }
  } catch (_) {
    // Ignorar errores al cerrar
  }
}

/**
 * Obtiene o crea una página autenticada EXCLUSIVA para `ownerKey` con sus credenciales del portal.
 */
async function obtenerPaginaAutenticada(ownerKey, usuarioPortal, clavePortal) {
  const key = limpiarOwnerKey(ownerKey);
  const existente = sesionesPorUsuario.get(key);

  if (existente && existente.promesaLogin && existente.usuarioPortal === usuarioPortal) {
    return existente.promesaLogin;
  }

  const contextoValido =
    existente &&
    existente.context &&
    existente.page &&
    !existente.page.isClosed() &&
    existente.usuarioPortal === usuarioPortal &&
    browserCompartido &&
    browserCompartido.isConnected();

  if (contextoValido) {
    programarLimpiezaInactividad(key);
    return existente.page;
  } else if (existente) {
    await cerrarSesionUsuario(key);
  }

  const estadoNuevo = {
    context: null,
    page: null,
    pestanas: [],
    esperaPestana: [],
    usuarioPortal,
    promesaLogin: null,
    timerInactividad: null,
  };

  const promesa = (async () => {
    const browser = await obtenerBrowserCompartido();
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1280, height: 900 },
    });
    await configurarBloqueoRecursos(context);

    const page = await context.newPage();
    page.setDefaultTimeout(25000);

    try {
      await page.goto(URL_PORTAL, { waitUntil: 'domcontentloaded', timeout: 45000 });

      const inputCorreo = page.getByRole('textbox', { name: 'correo electrónico' });
      await inputCorreo.waitFor({ state: 'visible', timeout: 45000 });
      await inputCorreo.fill(usuarioPortal);
      await page.getByRole('textbox', { name: 'contraseña' }).fill(clavePortal);
      await page.getByRole('button', { name: 'Comenzar' }).click();

      const btnNuevoEnvio = page.getByRole('button', { name: 'Nuevo Envio' });
      try {
        await btnNuevoEnvio.waitFor({ state: 'visible', timeout: 35000 });
      } catch (err) {
        throw new Error(
          'No se pudo iniciar sesión en Cargo Expreso. Verifica que tu correo y contraseña sean correctos.'
        );
      }

      estadoNuevo.context = context;
      estadoNuevo.page = page;
      estadoNuevo.pestanas = [
        {
          page,
          ocupada: false,
          formularioLimpio: false,
          promesaPreparacion: null,
        },
      ];
      programarLimpiezaInactividad(key);
      return page;
    } catch (error) {
      let captura = null;
      try {
        captura = await guardarCapturaPrivada(page, key, 'error-login-cargo');
      } catch (_) {}
      await context.close().catch(() => {});
      sesionesPorUsuario.delete(key);
      const errFinal = new Error(limpiarMensajeError(error.message));
      errFinal.captura = captura;
      throw errFinal;
    }
  })();

  estadoNuevo.promesaLogin = promesa;
  sesionesPorUsuario.set(key, estadoNuevo);

  try {
    return await promesa;
  } finally {
    if (estadoNuevo.promesaLogin === promesa) {
      estadoNuevo.promesaLogin = null;
    }
  }
}

/**
 * Pre-calienta la sesión aislada de un usuario en segundo plano.
 */
function precalentarSesion(ownerKey, usuarioPortal, clavePortal) {
  if (!ownerKey || !usuarioPortal || !clavePortal) return;
  const key = limpiarOwnerKey(ownerKey);
  console.log(`[Cargo Expreso][${key}] Pre-calentando sesión aislada en segundo plano...`);
  obtenerPaginaAutenticada(key, usuarioPortal, clavePortal)
    .then(() => {
      prepararSiguienteEnvioEnSegundoPlano(key);
      console.log(`[Cargo Expreso][${key}] Sesión lista para crear guías rápido.`);
    })
    .catch((err) => {
      console.warn(`[Cargo Expreso][${key}] Pre-calentamiento falló:`, err.message);
    });
}

async function centrarElemento(locator) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  await locator.evaluate((el) => {
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
  });
}

async function llenarCampoOj(locator, valor) {
  const texto = String(valor);
  await locator.fill(texto, { force: true, timeout: 15000 });
  await locator.press('Tab').catch(() => {});
}

// Los 18 departamentos oficiales de Honduras (sin tildes)
const DEPARTAMENTOS_HONDURAS = [
  'francisco morazan',
  'islas de la bahia',
  'gracias a dios',
  'santa barbara',
  'el paraiso',
  'atlantida',
  'choluteca',
  'comayagua',
  'ocotepeque',
  'intibuca',
  'cortes',
  'copan',
  'colon',
  'la paz',
  'lempira',
  'olancho',
  'valle',
  'yoro',
];

function separarMunicipioYDepartamento(ciudad) {
  const textoOriginal = String(ciudad || '').trim();
  if (!textoOriginal) return { municipio: '', departamento: '' };

  if (textoOriginal.includes(',')) {
    const partes = textoOriginal
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    return {
      municipio: partes[0] || textoOriginal,
      departamento: normalizarTextoComparacion(partes.slice(1).join(' ')),
    };
  }

  const norm = normalizarTextoComparacion(textoOriginal);
  for (const depto of DEPARTAMENTOS_HONDURAS) {
    if (norm.endsWith(` ${depto}`)) {
      const municipioLimpio = textoOriginal.slice(0, textoOriginal.length - depto.length).trim();
      if (municipioLimpio) {
        return { municipio: municipioLimpio, departamento: depto };
      }
    }
  }

  return { municipio: textoOriginal, departamento: '' };
}

function quitarTildes(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

async function abrirDesplegablePoblado(page, idLimpio) {
  const contenedorPoblado = page.locator(`#${idLimpio}`);
  await centrarElemento(contenedorPoblado);

  const inputFiltro = page.locator(`[id="oj-searchselect-filter-${idLimpio}|input"]`);
  if (await inputFiltro.isVisible().catch(() => false)) {
    return inputFiltro;
  }

  const flechaDesplegable = contenedorPoblado
    .locator('.oj-searchselect-arrow, .oj-searchselect-open-icon')
    .first();
  if (await flechaDesplegable.isVisible().catch(() => false)) {
    await flechaDesplegable.click({ force: true });
  } else {
    await page.locator(`[id="${idLimpio}|input"]`).click({ force: true });
  }

  const filtroVisible = await inputFiltro
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false);

  if (!filtroVisible) {
    await page.locator(`[id="${idLimpio}|input"]`).click({ force: true });
    await inputFiltro.waitFor({ state: 'visible', timeout: 10000 });
  }

  return inputFiltro;
}

async function buscarFilasEnDesplegable(
  page,
  inputFiltro,
  selectorFilas,
  terminoBusqueda,
  ciudadNorm,
  departamentoNorm,
  timeoutMs = 7000
) {
  const terminoLimpio = quitarTildes(terminoBusqueda);
  await inputFiltro.click({ force: true });
  await inputFiltro.fill('', { force: true });
  await inputFiltro.pressSequentially(terminoLimpio, { delay: 15 });

  // Esperamos hasta que haya al menos una fila con datos o un aviso explícito de "sin resultados"
  const estadoCarga = await page
    .waitForFunction(
      ({ sel, buscado, depto }) => {
        const els = Array.from(document.querySelectorAll(sel));
        let vioSinResultados = false;
        let vioCoincidencia = false;
        let vioCualquierFila = false;

        for (const el of els) {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const txt = (el.textContent || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toLowerCase();
          if (!txt || txt.includes('poblado/zona') || txt.includes('cargando')) continue;
          if (txt.includes('sin resultados') || txt.includes('no hay datos')) {
            vioSinResultados = true;
            continue;
          }
          vioCualquierFila = true;
          if (txt.includes(buscado)) {
            vioCoincidencia = true;
            break;
          }
          if (depto && txt.includes(depto)) {
            vioCualquierFila = true;
          }
        }

        if (vioCoincidencia) return 'coincidencia';
        if (vioSinResultados) return 'sin_resultados';
        if (vioCualquierFila) return 'filas';
        return null;
      },
      { sel: selectorFilas, buscado: ciudadNorm, depto: departamentoNorm },
      { timeout: timeoutMs }
    )
    .then((h) => h.jsonValue())
    .catch(() => 'timeout');

  if (estadoCarga === 'sin_resultados') {
    return { encontrado: false, sinResultadosExplicito: true, indice: -1, texto: '' };
  }
  if (estadoCarga === 'timeout') {
    return { encontrado: false, sinResultadosExplicito: false, indice: -1, texto: '' };
  }

  // Si cargaron filas pero aún no coincidió (ej. búsqueda por departamento), damos 350ms extra para que Oracle JET termine de pintar
  if (estadoCarga === 'filas') {
    await page.waitForTimeout(350);
  }

  // Buscamos el índice exacto de la mejor fila en 1 sola llamada (sin hacer clic sintético)
  const mejor = await page.evaluate(
    ({ sel, buscado, depto }) => {
      const els = Array.from(document.querySelectorAll(sel));
      let parcial = null;

      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        const textoOriginal = (el.innerText || el.textContent || '').trim();
        const textoNorm = textoOriginal
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
          .toLowerCase();

        if (
          !textoNorm ||
          textoNorm.includes('poblado/zona') ||
          textoNorm.includes('no hay datos') ||
          textoNorm.includes('sin resultados') ||
          textoNorm.includes('cargando')
        ) {
          continue;
        }

        if (depto && textoNorm.includes(buscado) && textoNorm.includes(depto)) {
          return { indice: i, texto: textoOriginal };
        }

        if (!parcial && textoNorm.includes(buscado)) {
          parcial = { indice: i, texto: textoOriginal };
        }
      }

      return parcial;
    },
    { sel: selectorFilas, buscado: ciudadNorm, depto: departamentoNorm }
  );

  if (mejor && mejor.indice >= 0) {
    return {
      encontrado: true,
      sinResultadosExplicito: false,
      indice: mejor.indice,
      texto: mejor.texto,
    };
  }

  return { encontrado: false, sinResultadosExplicito: true, indice: -1, texto: '' };
}

async function seleccionarPobladoOracleJet(page, ciudad, contenedorId = '#pobladoDestinatarioId') {
  const idLimpio = contenedorId.replace(/^#/, '');
  const inputFiltro = await abrirDesplegablePoblado(page, idLimpio);

  const { municipio, departamento } = separarMunicipioYDepartamento(ciudad);
  const textoBusqueda = municipio || String(ciudad || '').trim();
  const ciudadNorm = normalizarTextoComparacion(textoBusqueda);

  const selectorFilas = [
    `#lovDropdown_${idLimpio} tbody tr`,
    `#lovDropdown_${idLimpio} .oj-table-body-row`,
    `#lovDropdown_${idLimpio} [role="row"]`,
    '.oj-popup tbody tr',
    '.oj-popup .oj-table-body-row',
  ].join(', ');

  // Intento 1: buscar por municipio (sin tildes)
  let resultado = await buscarFilasEnDesplegable(
    page,
    inputFiltro,
    selectorFilas,
    textoBusqueda,
    ciudadNorm,
    departamento,
    8000
  );

  // Intento 2: si no salió por municipio y tenemos departamento, buscar por departamento y localizar el municipio
  if (!resultado.encontrado && departamento && departamento !== ciudadNorm) {
    const inputFiltro2 = await abrirDesplegablePoblado(page, idLimpio);
    resultado = await buscarFilasEnDesplegable(
      page,
      inputFiltro2,
      selectorFilas,
      departamento,
      ciudadNorm,
      departamento,
      8000
    );
  }

  if (resultado.encontrado && resultado.indice >= 0) {
    const filaObjetivo = page.locator(selectorFilas).nth(resultado.indice);
    await filaObjetivo.click({ force: true });
    registrarCobertura(ciudad, true, resultado.texto);
    return resultado.texto;
  }

  // Solo guardamos en caché "sin_cobertura" si el portal confirmó explícitamente que no existe
  if (resultado.sinResultadosExplicito) {
    registrarCobertura(ciudad, false, '');
  }
  throw new Error(
    `Cargo Expreso no tiene cobertura en "${ciudad}". Intenta enviarlo a la agencia más cercana o cambia de ciudad/empresa.`
  );
}

/**
 * Consulta rápidamente en el desplegable ya abierto del portal si una ciudad tiene cobertura,
 * usando búsqueda por municipio y respaldo por departamento sin alterar el formulario.
 */
async function verificarCoberturaEnPortal(ownerKey, ciudad) {
  const local = verificarCoberturaLocal(ciudad);
  if (local.estado !== 'desconocido') {
    return local;
  }

  const key = limpiarOwnerKey(ownerKey);
  const sesion = sesionesPorUsuario.get(key);
  if (!sesion || sesion.promesaLogin || !Array.isArray(sesion.pestanas)) {
    return { estado: 'desconocido' };
  }

  const pestanaLibre = sesion.pestanas.find(
    (p) => !p.ocupada && !p.promesaPreparacion && p.formularioLimpio && p.page && !p.page.isClosed()
  );
  if (!pestanaLibre) {
    return { estado: 'desconocido' };
  }

  const page = pestanaLibre.page;
  const idLimpio = 'pobladoDestinatarioId';
  const contenedorPoblado = page.locator(`#${idLimpio}`);
  if (!(await contenedorPoblado.isVisible().catch(() => false))) {
    return { estado: 'desconocido' };
  }

  pestanaLibre.ocupada = true;
  try {
    const inputFiltro = await abrirDesplegablePoblado(page, idLimpio);
    const { municipio, departamento } = separarMunicipioYDepartamento(ciudad);
    const textoBusqueda = municipio || String(ciudad || '').trim();
    const ciudadNorm = normalizarTextoComparacion(textoBusqueda);

    const selectorFilas = [
      `#lovDropdown_${idLimpio} tbody tr`,
      `#lovDropdown_${idLimpio} .oj-table-body-row`,
      `#lovDropdown_${idLimpio} [role="row"]`,
      '.oj-popup tbody tr',
      '.oj-popup .oj-table-body-row',
    ].join(', ');

    let resultado = await buscarFilasEnDesplegable(
      page,
      inputFiltro,
      selectorFilas,
      textoBusqueda,
      ciudadNorm,
      departamento,
      3500
    );

    if (!resultado.encontrado && departamento && departamento !== ciudadNorm) {
      const inputFiltro2 = await abrirDesplegablePoblado(page, idLimpio);
      resultado = await buscarFilasEnDesplegable(
        page,
        inputFiltro2,
        selectorFilas,
        departamento,
        ciudadNorm,
        departamento,
        3500
      );
    }

    await inputFiltro.fill('', { force: true }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});

    if (resultado.encontrado) {
      registrarCobertura(ciudad, true, resultado.texto);
      return { estado: 'con_cobertura', coincidencia: resultado.texto };
    }
    if (resultado.sinResultadosExplicito) {
      registrarCobertura(ciudad, false, '');
      return {
        estado: 'sin_cobertura',
        motivo: `Cargo Expreso no tiene cobertura en "${ciudad}".`,
      };
    }

    return { estado: 'desconocido' };
  } catch (_) {
    await page.keyboard.press('Escape').catch(() => {});
    return { estado: 'desconocido' };
  } finally {
    pestanaLibre.ocupada = false;
  }
}

async function llenarPrimerCampoVisible(page, selectores, valor, descripcion) {
  for (const selector of selectores) {
    const loc = page.locator(selector).first();
    if (await loc.isVisible().catch(() => false)) {
      await llenarCampoOj(loc, valor);
      return;
    }
  }
  throw new Error(`No se encontró el campo de ${descripcion} en Cargo Expreso.`);
}

async function seleccionarPobladoRemitente(page, ciudad) {
  const idsCandidatos = ['#pobladoRemitenteId', '#pobladoOrigenId'];
  for (const id of idsCandidatos) {
    if (await page.locator(id).first().isVisible().catch(() => false)) {
      return seleccionarPobladoOracleJet(page, ciudad, id);
    }
  }
  const porAttr = page.locator('[id^="pobladoRemi" i], [id*="pobladoOrigen" i]').first();
  if (await porAttr.isVisible().catch(() => false)) {
    const idReal = await porAttr.getAttribute('id');
    if (idReal) {
      return seleccionarPobladoOracleJet(page, ciudad, `#${idReal}`);
    }
  }
  throw new Error('No se encontró el desplegable de ciudad/poblado del remitente en Cargo Expreso.');
}

/**
 * Crea (o simula en modo prueba) una guía en Cargo Expreso dentro del contexto aislado del usuario.
 */
async function crearGuia(datos, opciones = {}) {
  const ownerKey = limpiarOwnerKey(opciones.ownerKey);
  const usuarioPortal = String(opciones.usuario || '').trim();
  const clavePortal = String(opciones.clave || '');
  const tipoRemitente =
    datos.tipo_remitente || (opciones.remitenteFavorito ? 'favorito' : '');
  const remitenteFavorito = String(
    datos.remitente_favorito || opciones.remitenteFavorito || ''
  ).trim();

  const modoPrueba =
    typeof opciones.modoPrueba === 'boolean'
      ? opciones.modoPrueba
      : String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false';

  if (!usuarioPortal || !clavePortal) {
    throw new Error(
      'Faltan tus credenciales del portal de Cargo Expreso. Haz clic en "Empresa" para ingresarlas.'
    );
  }

  if (tipoRemitente === 'favorito' && !remitenteFavorito) {
    throw new Error(
      'Falta indicar el nombre exacto del Remitente Favorito para Cargo Expreso.'
    );
  }
  if (tipoRemitente !== 'favorito' && tipoRemitente !== 'otra_persona') {
    throw new Error(
      'Debes indicar si el remitente es un favorito o una otra persona.'
    );
  }

  const telefonoSinGuion = limpiarTelefono8Digitos(datos.telefono);
  const pesoLb = convertirKgALibras(datos.peso_kg);
  const obsLimpias =
    typeof datos.observaciones === 'string'
      ? datos.observaciones
          .replace(/[^\p{L}\p{N}\s.,\-/#()]/gu, '')
          .replace(/\s+/g, ' ')
          .trim()
      : '';
  const referencia = obsLimpias || 'A';
  const contenido =
    typeof datos.contenido === 'string' && datos.contenido.trim()
      ? datos.contenido.trim()
      : 'tenis';

  let page = null;
  let sesion = null;
  let pestana = null;

  try {
    const adquirida = await adquirirPestana(ownerKey, usuarioPortal, clavePortal);
    sesion = adquirida.sesion;
    pestana = adquirida.pestana;
    page = pestana.page;

    const yaEnFormularioLimpio = Boolean(
      pestana.formularioLimpio &&
        (await page.locator('#pobladoDestinatarioId').isVisible().catch(() => false))
    );
    pestana.formularioLimpio = false;

    // 2. Ir a Nuevo Envío (si no estaba ya pre-abierto y limpio)
    if (!yaEnFormularioLimpio) {
      const abierto = await abrirFormularioNuevoEnvio(page, null);
      if (!abierto) {
        await page.goto(URL_PORTAL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const btnNuevoEnvio = page.getByRole('button', { name: 'Nuevo Envio' });
        await btnNuevoEnvio.waitFor({ state: 'visible', timeout: 30000 });
        await btnNuevoEnvio.click();
      }
    }

    // 3. Seleccionar o llenar Remitente
    if (tipoRemitente === 'favorito') {
      const btnFavoritos = page
        .locator('#btnRemiFavToggle')
        .getByRole('button', { name: 'Favoritos' });
      await btnFavoritos.waitFor({ state: 'visible' });
      await btnFavoritos.click();

      const opcionElegirFavorito = page.getByText('Elegir favorito').first();
      await opcionElegirFavorito.waitFor({ state: 'visible' });
      await opcionElegirFavorito.click();

      const celdaRemitente = page.getByRole('gridcell', { name: remitenteFavorito }).first();
      try {
        await celdaRemitente.waitFor({ state: 'visible', timeout: 12000 });
      } catch (err) {
        throw new Error(
          `No se encontró el remitente favorito "${remitenteFavorito}" en tu cuenta de Cargo Expreso.`
        );
      }
      await celdaRemitente.click();
    } else {
      const telRemitente = limpiarTelefono8Digitos(datos.remitente_telefono);
      await seleccionarPobladoRemitente(page, datos.remitente_ciudad);
      await llenarPrimerCampoVisible(
        page,
        ['[id="remiDireccion|input"]', '[id*="remiDireccion" i]'],
        datos.remitente_direccion,
        'dirección del remitente'
      );
      await llenarPrimerCampoVisible(
        page,
        ['[id="inputRemiNombreContacto|input"]', '[id*="RemiNombre" i]'],
        datos.remitente_nombre,
        'nombre del remitente'
      );
      await llenarPrimerCampoVisible(
        page,
        ['[id="inputRemiTelefonoContacto|input"]', '[id*="RemiTelefono" i]'],
        telRemitente,
        'teléfono del remitente'
      );
    }

    // 4. Datos del Destinatario
    await seleccionarPobladoOracleJet(page, datos.ciudad);

    await llenarCampoOj(page.locator('[id="destiDireccion|input"]'), datos.direccion);
    await llenarCampoOj(page.getByRole('textbox', { name: 'Referencia 1' }), referencia);
    await llenarCampoOj(
      page.locator('[id="inputDestiNombreContacto|input"]'),
      datos.nombre_destinatario
    );
    await llenarCampoOj(
      page.locator('[id="inputDestiTelefonoContacto|input"]'),
      telefonoSinGuion
    );

    // 5. Servicio (Estándar si monto_cobrar es 0 / ya pagó, o COD si hay cobro) y Paquete
    const esEstandar = Number(datos.monto_cobrar) <= 0;
    const selectServicio = page.getByLabel('Tipo de servicio:');
    await centrarElemento(selectServicio);
    await selectServicio.click({ force: true });

    const opcionServicio = page
      .getByRole('gridcell', {
        name: esEstandar ? /Servicio Est[aá]ndar/i : 'Servicio COD',
      })
      .first();
    await opcionServicio.waitFor({ state: 'visible', timeout: 10000 });
    await opcionServicio.click();

    const inputContenido = page.getByRole('textbox', { name: 'Contenido de la pieza' });
    const inputPeso = page.getByRole('spinbutton', { name: 'Peso lb' });
    const inputCantidad = page.getByRole('spinbutton', { name: 'Cantidad de piezas iguales' });
    const inputMontoCod = page.getByRole('spinbutton', { name: 'Monto COD a Cobrar por Pieza' });
    const inputMontoEstandar = page
      .getByRole('spinbutton', { name: /Monto|Valor/i })
      .first();
    const btnAgregarPaquete = page.getByRole('button', { name: 'Agregar Paquete' });

    if (esEstandar) {
      await inputContenido.waitFor({ state: 'visible', timeout: 12000 });
    } else {
      await inputMontoCod.waitFor({ state: 'visible', timeout: 12000 });
    }

    async function llenarYAgregarPaquete() {
      await llenarCampoOj(inputContenido, contenido);
      await llenarCampoOj(inputPeso, pesoLb);
      await llenarCampoOj(inputCantidad, '1');

      if (esEstandar) {
        if (await inputMontoEstandar.isVisible().catch(() => false)) {
          await llenarCampoOj(inputMontoEstandar, '1');
        }
      } else {
        await llenarCampoOj(inputMontoCod, datos.monto_cobrar);
      }

      await centrarElemento(btnAgregarPaquete);
      await btnAgregarPaquete.click();
    }

    await llenarYAgregarPaquete();

    const filaPiezaAgregada = page
      .locator('tbody tr', { hasText: esEstandar ? /Est[aá]ndar/i : 'Servicio COD' })
      .first();
    let piezaAgregada = await filaPiezaAgregada
      .waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false);

    if (!piezaAgregada) {
      await llenarYAgregarPaquete();
      piezaAgregada = await filaPiezaAgregada
        .waitFor({ state: 'visible', timeout: 6000 })
        .then(() => true)
        .catch(() => false);
    }

    if (!piezaAgregada) {
      throw new Error(
        'No se pudo agregar el paquete a la tabla "Piezas agregadas" en Cargo Expreso.'
      );
    }

    // 6. Siguiente y aceptar Términos y Condiciones
    const btnSiguiente = page.getByRole('button', { name: 'Siguiente' });
    await centrarElemento(btnSiguiente);
    await btnSiguiente.waitFor({ state: 'visible' });
    await btnSiguiente.click();

    const chkTerminos = page.getByRole('checkbox', { name: /He leído y acepto los té/i });
    const modalErrorPortal = page.getByText('Hubo un error', { exact: true }).first();

    const resultadoPaso = await Promise.race([
      chkTerminos.waitFor({ state: 'visible', timeout: 15000 }).then(() => 'terminos'),
      modalErrorPortal.waitFor({ state: 'visible', timeout: 15000 }).then(() => 'error_portal'),
    ]);

    if (resultadoPaso === 'error_portal') {
      const btnOkModal = page.getByRole('button', { name: 'OK' }).first();
      if (await btnOkModal.isVisible().catch(() => false)) {
        await btnOkModal.click().catch(() => {});
      }
      throw new Error(
        'Cargo Expreso rechazó uno o más campos del formulario ("Hubo un error"). Revisa la captura.'
      );
    }

    // Esperamos a que termine "Calculando, por favor espere" antes de marcar términos
    const overlayCalculando = page.getByText(/Calculando, por favor espere/i).first();
    await overlayCalculando.waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {});

    await centrarElemento(chkTerminos);
    await chkTerminos.check();

    // MODO DE PRUEBA: nos detenemos SIN presionar "Generar Envío" y guardamos captura privada
    if (modoPrueba) {
      const rutaCaptura = await guardarCapturaPrivada(page, ownerKey, 'prueba-cargo-expreso');
      return {
        estado: 'prueba',
        captura: rutaCaptura,
      };
    }

    // 7. MODO REAL: presionar "Generar Envío", extraer código y descargar guía privada
    const btnGenerarEnvio = page.getByRole('button', { name: 'Generar Envío' });
    await centrarElemento(btnGenerarEnvio);
    await btnGenerarEnvio.waitFor({ state: 'visible' });
    await btnGenerarEnvio.click();

    const textoTransaccionLocator = page.getByText(/El número de transacción es/i).first();
    await textoTransaccionLocator.waitFor({ state: 'visible', timeout: 30000 });
    const textoCompleto = await textoTransaccionLocator.innerText();

    const coincidencia = textoCompleto.match(/El número de transacción es\s+([A-Z0-9-]+)/i);
    if (!coincidencia || !coincidencia[1]) {
      throw new Error(
        `El envío se generó pero no se pudo leer el número de transacción en: "${textoCompleto}"`
      );
    }
    const numeroTransaccion = coincidencia[1].trim();

    const btnDescargar = page.getByRole('button', { name: 'Descargar guía' });
    await btnDescargar.waitFor({ state: 'visible', timeout: 20000 });

    const promesaDescarga = page.waitForEvent('download', { timeout: 25000 });
    await btnDescargar.click();
    const descarga = await promesaDescarga;

    const rutaTemporal = await descarga.path();
    const extension = rutaTemporal ? detectarExtensionArchivo(rutaTemporal) : '.pdf';

    const carpetaGuiasUsuario = path.join(DIR_GUIAS_BASE, ownerKey);
    asegurarCarpeta(carpetaGuiasUsuario);

    const nombreSeguro = numeroTransaccion.replace(/[^A-Za-z0-9-_]/g, '');
    const nombreArchivo = `${nombreSeguro}${extension}`;
    const rutaDestino = path.join(carpetaGuiasUsuario, nombreArchivo);

    await descarga.saveAs(rutaDestino);

    return {
      estado: 'creada',
      numero_transaccion: numeroTransaccion,
      archivo_guia: `/api/archivos/guias/${nombreArchivo}`,
    };
  } catch (error) {
    let rutaCapturaError = error.captura || null;
    if (!rutaCapturaError && page && !page.isClosed()) {
      try {
        rutaCapturaError = await guardarCapturaPrivada(page, ownerKey, 'error-cargo-expreso');
      } catch (_) {}
    }

    const errorFinal = new Error(limpiarMensajeError(error.message));
    errorFinal.captura = rutaCapturaError;
    throw errorFinal;
  } finally {
    if (sesion && pestana) {
      liberarPestana(ownerKey, sesion, pestana);
    }
  }
}

module.exports = {
  DIR_CAPTURAS_BASE,
  DIR_GUIAS_BASE,
  crearGuia,
  precalentarSesion,
  cerrarSesionUsuario,
  verificarCoberturaEnPortal,
  convertirKgALibras,
  limpiarTelefono8Digitos,
  detectarExtensionArchivo,
};
