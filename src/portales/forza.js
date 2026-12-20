/**
 * Módulo de automatización con Playwright para el portal de Forza Delivery Express (Honduras).
 *
 * URL oficial: https://portal.forzadelivery.com/design/dashboard
 *
 * Flujo de sesión persistente:
 * - Usa el Chrome real instalado en Windows (channel: 'chrome', headless: false) con el
 *   perfil persistente en ./perfiles/forza (sin --no-sandbox ni banderas extra).
 * - El usuario inicia sesión manualmente (y resuelve Cloudflare si aparece) ejecutando:
 *       node login-forza.js
 * - Al crear una guía, este módulo abre el perfil, comprueba si la sesión sigue activa en
 *   el dashboard y, si aparece Cloudflare o pantalla de login, SE DETIENE de inmediato con
 *   un mensaje claro para que el usuario ejecute login-forza.js.
 * - Al terminar (éxito o error), siempre cierra el navegador sin borrar ./perfiles/forza.
 * - Cálculo COD exacto: primero agrega el paquete, lee "Valor de este envío" (ej. L. 139.00)
 *   y coloca (monto_cobrar - costoEnvio) en Monto COD (ej. 900 - 139 = 761).
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const URL_DASHBOARD = 'https://portal.forzadelivery.com/design/dashboard';
const URL_CREAR_COD = 'https://portal.forzadelivery.com/design/individual/crear-guia/cod';

const DIR_STORAGE = path.join(__dirname, '..', '..', 'storage');
const DIR_CAPTURAS_BASE = path.join(DIR_STORAGE, 'capturas');
const DIR_GUIAS_BASE = path.join(DIR_STORAGE, 'guias');
const DIR_PERFIL_FORZA = path.join(__dirname, '..', '..', 'perfiles', 'forza');

const MENSAJE_SESION_EXPIRADA =
  'La sesión de Forza expiró. Ejecuta "node login-forza.js", inicia sesión manualmente (y resuelve Cloudflare si aparece), cierra Chrome y vuelve a intentar.';

let forzaEnUso = false;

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
  return String(mensaje || 'Error inesperado en Forza.')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .trim();
}

function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function limpiarTelefono8Digitos(telefono) {
  let digitos = String(telefono || '').replace(/\D/g, '');
  if (digitos.length === 11 && digitos.startsWith('504')) {
    digitos = digitos.slice(3);
  }
  return digitos;
}

function convertirKgALibras(pesoKg) {
  const num = Number(pesoKg);
  if (!Number.isFinite(num) || num <= 0) return 1;
  return Math.max(1, Math.ceil(num * 2.20462));
}

function detectarExtensionArchivo(rutaTemporal) {
  try {
    const fd = fs.openSync(rutaTemporal, 'r');
    const cabecera = Buffer.alloc(8);
    fs.readSync(fd, cabecera, 0, 8, 0);
    fs.closeSync(fd);

    if (cabecera.slice(0, 4).toString('ascii') === '%PDF') return '.pdf';
    if (cabecera[0] === 0x89 && cabecera[1] === 0x50 && cabecera[2] === 0x4e && cabecera[3] === 0x47) {
      return '.png';
    }
    if (cabecera[0] === 0xff && cabecera[1] === 0xd8 && cabecera[2] === 0xff) {
      return '.jpg';
    }
  } catch (_) {}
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

/**
 * Detecta si la página actual muestra verificación de Cloudflare o pantalla de login.
 */
async function detectarBloqueoOLogin(page) {
  const url = page.url();
  const titulo = await page.title().catch(() => '');

  if (
    url.includes('__cf_chl_') ||
    /just a moment|attention required|cloudflare/i.test(titulo)
  ) {
    return 'cloudflare';
  }

  const hayTextoCloudflare = await page
    .getByText(/Performing security verification|Verify you are human|Verifying/i)
    .first()
    .isVisible()
    .catch(() => false);
  if (hayTextoCloudflare) return 'cloudflare';

  const hayInputPassword = await page
    .locator('input[type="password"]')
    .first()
    .isVisible()
    .catch(() => false);
  if (hayInputPassword || /\/login/i.test(url)) return 'login';

  return null;
}

/**
 * Verifica que la sesión en ./perfiles/forza siga activa y navega a "Nuevo servicio COD".
 * Si aparece Cloudflare o pantalla de login, se detiene de inmediato sin intentar resolverlo.
 */
async function verificarSesionYEntrarACOD(page) {
  await page.goto(URL_DASHBOARD, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2500);

  const estadoBloqueo = await detectarBloqueoOLogin(page);
  if (estadoBloqueo) {
    throw new Error(MENSAJE_SESION_EXPIRADA);
  }

  const menuCod = page.getByText('Servicio C.O.D.', { exact: false }).first();
  const tituloCod = page.getByText('Nuevo servicio COD', { exact: false }).first();

  const enDashboard = await Promise.race([
    menuCod.waitFor({ state: 'visible', timeout: 10000 }).then(() => true),
    tituloCod.waitFor({ state: 'visible', timeout: 10000 }).then(() => true),
  ]).catch(() => false);

  if (!enDashboard) {
    throw new Error(MENSAJE_SESION_EXPIRADA);
  }

  // Entrar a "Servicio C.O.D."
  if (await menuCod.isVisible().catch(() => false)) {
    await menuCod.click();
    await page.waitForTimeout(800);
  }

  if (!page.url().includes('/crear-guia/cod')) {
    await page.goto(URL_CREAR_COD, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }

  const bloqueoDespues = await detectarBloqueoOLogin(page);
  if (bloqueoDespues) {
    throw new Error(MENSAJE_SESION_EXPIRADA);
  }

  await tituloCod.waitFor({ state: 'visible', timeout: 20000 });
}

/**
 * Selecciona una opción dentro de los modales con buscador de Forza
 * ("Referencias", "Poblados", "Cuenta a depositar", "Opciones").
 */
async function seleccionarEnModalLista(page, textoBuscar, opciones = {}) {
  const { usarBuscador = true, elegirPrimeroSiNoCoincide = true } = opciones;

  await page.waitForTimeout(400);

  if (usarBuscador && textoBuscar) {
    const inputBusqueda = page
      .locator('input[placeholder*="Búsqueda" i], input[placeholder*="Buscar" i], input[type="search"]')
      .last();

    if (await inputBusqueda.isVisible().catch(() => false)) {
      await inputBusqueda.click();
      await inputBusqueda.fill('');
      await inputBusqueda.fill(textoBuscar);
      await page.waitForTimeout(700);
    }
  }

  const objetivoNorm = normalizarTexto(textoBuscar);

  const seleccionado = await page.evaluate(
    ({ objetivoNorm: target, fallbackFirst }) => {
      const esVisible = (el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 40 &&
          rect.height > 15 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          Number(style.opacity) > 0
        );
      };

      const norm = (t) =>
        String(t || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
          .toLowerCase();

      const modales = Array.from(
        document.querySelectorAll(
          '[role="dialog"], .modal, .p-dialog, .cdk-overlay-pane, .MuiDialog-root, [class*="modal" i]'
        )
      ).filter(esVisible);

      const contenedor = modales.length > 0 ? modales[modales.length - 1] : document.body;

      const candidatos = Array.from(
        contenedor.querySelectorAll('li, tr, [role="option"], .list-group-item, .item, div, p, span')
      ).filter((el) => {
        if (!esVisible(el)) return false;
        const txt = (el.innerText || '').trim();
        if (!txt || txt.length > 140) return false;
        const txtNorm = norm(txt);
        if (
          txtNorm === 'busqueda' ||
          txtNorm === 'referencias' ||
          txtNorm === 'poblados' ||
          txtNorm === 'opciones' ||
          txtNorm === 'cuenta a depositar' ||
          txtNorm.startsWith('crear nueva cuenta')
        ) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.height <= 75;
      });

      const hojas = candidatos.filter(
        (el) => !candidatos.some((otro) => otro !== el && el.contains(otro))
      );

      if (hojas.length === 0) return null;

      if (target) {
        const exacto = hojas.find((el) => norm(el.innerText) === target);
        if (exacto) {
          exacto.click();
          return exacto.innerText.trim();
        }
        const empieza = hojas.find((el) => norm(el.innerText).startsWith(target));
        if (empieza) {
          empieza.click();
          return empieza.innerText.trim();
        }
        const contiene = hojas.find((el) => norm(el.innerText).includes(target));
        if (contiene) {
          contiene.click();
          return contiene.innerText.trim();
        }
      }

      if (fallbackFirst && hojas.length > 0) {
        hojas[0].click();
        return hojas[0].innerText.trim();
      }

      return null;
    },
    { objetivoNorm, fallbackFirst: elegirPrimeroSiNoCoincide }
  );

  await page.waitForTimeout(450);
  return seleccionado;
}

/**
 * Llena el modal "Nueva dirección favorita - Destino" con los 5 datos esenciales:
 * Nombre, Referencia (Casa/Trabajo), Poblado/Municipio, Teléfono y Dirección exacta.
 */
async function crearDireccionDestino(page, datos) {
  const btnCrearDestino = page
    .locator('text=/Crear dirección de destino|Editar dirección de destino/i')
    .first();
  await btnCrearDestino.waitFor({ state: 'visible', timeout: 15000 });
  await btnCrearDestino.click();

  const tituloModal = page.getByText(/Nueva dirección/i).first();
  await tituloModal.waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(400);

  // 1. Nombre *
  const inputNombre = page.locator('input[placeholder*="Ingresar Nombre" i]').last();
  await inputNombre.waitFor({ state: 'visible', timeout: 10000 });
  await inputNombre.fill(datos.nombre_destinatario);

  // 2. Referencia *
  const referenciaDeseada = /trabajo|oficina|empresa|negocio/i.test(datos.observaciones || '')
    ? 'Trabajo'
    : 'Casa';
  const selectorReferencia = page
    .locator('input[placeholder*="Lugar en la ciudad" i], [placeholder*="Lugar en la ciudad" i]')
    .last()
    .or(page.getByText('Lugar en la ciudad', { exact: false }).last());

  await selectorReferencia.first().click();
  const refElegida = await seleccionarEnModalLista(page, referenciaDeseada, {
    usarBuscador: false,
    elegirPrimeroSiNoCoincide: true,
  });
  if (!refElegida) {
    throw new Error('No se pudo seleccionar la Referencia (Casa/Trabajo) en Forza.');
  }

  // 3. Poblado, municipio, departamento *
  const selectorPoblado = page
    .locator('input[placeholder*="Seleccione Poblado" i], [placeholder*="Seleccione Poblado" i]')
    .last()
    .or(page.getByText('Seleccione Poblado', { exact: false }).last());

  await selectorPoblado.first().click();
  const pobladoElegido = await seleccionarEnModalLista(page, datos.ciudad, {
    usarBuscador: true,
    elegirPrimeroSiNoCoincide: true,
  });
  if (!pobladoElegido) {
    throw new Error(`No se pudo encontrar el poblado/municipio "${datos.ciudad}" en Forza.`);
  }

  // 4. Teléfono * (8 dígitos sin +504)
  const telefono8 = limpiarTelefono8Digitos(datos.telefono);
  const inputTelModal = page
    .locator(
      '[role="dialog"] input[type="tel"], .modal input[type="tel"], .cdk-overlay-pane input[type="tel"], [class*="modal" i] input[placeholder*="tel" i]'
    )
    .last();

  if (await inputTelModal.isVisible().catch(() => false)) {
    await inputTelModal.scrollIntoViewIfNeeded().catch(() => {});
    await inputTelModal.fill(telefono8);
  } else {
    const inputTelRespaldo = page
      .locator('label:has-text("Teléfono")')
      .last()
      .locator('xpath=following::input[not(@type="hidden")][1]');
    await inputTelRespaldo.scrollIntoViewIfNeeded().catch(() => {});
    await inputTelRespaldo.fill(telefono8);
  }

  // 5. Dirección exacta *
  const inputDirExacta = page
    .locator('input[placeholder*="Ingrese la dirección" i], textarea[placeholder*="Ingrese la dirección" i]')
    .last();
  await inputDirExacta.scrollIntoViewIfNeeded().catch(() => {});
  await inputDirExacta.waitFor({ state: 'visible', timeout: 10000 });
  await inputDirExacta.fill(datos.direccion);

  // Guardar dirección
  const btnGuardarDir = page
    .locator('button:has-text("Guardar"), button:has-text("Crear"), button:has-text("Aceptar")')
    .last();
  await btnGuardarDir.scrollIntoViewIfNeeded().catch(() => {});
  await btnGuardarDir.waitFor({ state: 'visible', timeout: 10000 });
  await btnGuardarDir.click();

  await tituloModal.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
}

/**
 * Lee el "Valor de este envío" (ej. "L. 139.00") en el panel derecho de Forza.
 */
async function leerCostoEnvioForza(page) {
  const limite = Date.now() + 15000;
  while (Date.now() < limite) {
    const monto = await page.evaluate(() => {
      const nodos = Array.from(document.querySelectorAll('*'));
      const etiqueta = nodos.find(
        (el) => el.children.length === 0 && /Valor de este env[ií]o/i.test(el.textContent || '')
      );
      if (!etiqueta) return null;

      let padre = etiqueta.parentElement;
      for (let i = 0; i < 4 && padre; i++) {
        const texto = padre.innerText || '';
        const match = texto.match(/L\.?\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/i);
        if (match && match[1]) {
          const valor = Number(match[1].replace(/,/g, ''));
          if (Number.isFinite(valor) && valor > 0) {
            return valor;
          }
        }
        padre = padre.parentElement;
      }
      return null;
    });

    if (monto && monto > 0) return monto;
    await page.waitForTimeout(500);
  }

  throw new Error(
    'No se pudo leer el "Valor de este envío" en Forza después de agregar el paquete.'
  );
}

/**
 * Llena el campo "Monto COD" en el paso 4 ("4. Indica el monto a cobrar C.O.D.").
 */
async function llenarMontoCOD(page, montoNeto) {
  const valorTexto = Number.isInteger(montoNeto) ? String(montoNeto) : montoNeto.toFixed(2);

  const inputCod = page
    .locator(
      'input[placeholder*="Monto COD" i], input[aria-label*="Monto COD" i], input[name*="cod" i]'
    )
    .first();

  if (await inputCod.isVisible().catch(() => false)) {
    await inputCod.click();
    await inputCod.fill('');
    await inputCod.fill(valorTexto);
    await inputCod.press('Tab').catch(() => {});
    return;
  }

  const inputPorSeccion = page
    .locator('text=/Indica el monto a cobrar/i')
    .first()
    .locator('xpath=following::input[not(@type="hidden")][1]');
  await inputPorSeccion.waitFor({ state: 'visible', timeout: 10000 });
  await inputPorSeccion.click();
  await inputPorSeccion.fill('');
  await inputPorSeccion.fill(valorTexto);
  await inputPorSeccion.press('Tab').catch(() => {});
}

/**
 * Crea una guía COD en Forza Delivery Express.
 * Abre Chrome con el perfil persistente ./perfiles/forza y lo cierra al terminar.
 */
async function crearGuia(datos, opciones = {}) {
  if (forzaEnUso) {
    throw new Error('Ya hay una guía de Forza procesándose. Espera unos segundos a que termine.');
  }

  const ownerKey = limpiarOwnerKey(opciones.ownerKey);
  const modoPrueba = opciones.modoPrueba !== false;

  asegurarCarpeta(DIR_PERFIL_FORZA);
  forzaEnUso = true;

  let context = null;
  let page = null;

  try {
    context = await chromium.launchPersistentContext(DIR_PERFIL_FORZA, {
      channel: 'chrome',
      headless: false,
      acceptDownloads: true,
      viewport: null,
    });

    page = context.pages()[0] || (await context.newPage());

    // 1. Verificar que la sesión siga activa (si hay Cloudflare o login, detenerse)
    await verificarSesionYEntrarACOD(page);

    // 2. Paso 2: Crear dirección de destino con los 5 campos esenciales
    await crearDireccionDestino(page, datos);

    if (datos.observaciones) {
      const inputInstr = page
        .locator(
          'input[placeholder*="instrucciones para la entrega" i], textarea[placeholder*="instrucciones para la entrega" i]'
        )
        .first();
      if (await inputInstr.isVisible().catch(() => false)) {
        await inputInstr.fill(datos.observaciones);
      }
    }

    // 3. Paso 3: Seleccionar "Cobro contra entrega"
    const opcionContraEntrega = page.getByText('Cobro contra entrega', { exact: false }).first();
    await opcionContraEntrega.waitFor({ state: 'visible', timeout: 10000 });
    await opcionContraEntrega.click();
    await page.waitForTimeout(400);

    // 4. Paso 4 (Parte A): Seleccionar "Cuenta de depósito *"
    const seccionCuenta = page
      .locator('text=/Cuenta de dep[oó]sito/i')
      .first()
      .locator(
        'xpath=following::*[contains(text(),"Seleccione una opci") or self::input or self::select][1]'
      );

    if (await seccionCuenta.isVisible().catch(() => false)) {
      await seccionCuenta.click();
      await seleccionarEnModalLista(page, '', {
        usarBuscador: false,
        elegirPrimeroSiNoCoincide: true,
      });
    }

    // 5. Paso 5: Elegir tamaño de caja según peso y presionar "+ Agregar paquete"
    const pesoLb = convertirKgALibras(datos.peso_kg);
    let tamanoCaja = 'Pequeño';
    if (pesoLb > 20) tamanoCaja = 'Grande';
    else if (pesoLb > 10) tamanoCaja = 'Mediano';

    const radioCaja = page.getByText(tamanoCaja, { exact: true }).first();
    if (await radioCaja.isVisible().catch(() => false)) {
      await radioCaja.click();
    }

    const btnAgregarPaquete = page.getByRole('button', { name: /Agregar paquete/i }).first();
    await btnAgregarPaquete.waitFor({ state: 'visible', timeout: 10000 });
    await btnAgregarPaquete.click();

    // 6. Leer el costo de envío calculado por Forza (ej. L. 139.00)
    const costoEnvio = await leerCostoEnvioForza(page);

    // 7. Paso 4 (Parte B): Monto COD = Total deseado - Costo de envío
    const montoTotalDeseado = Number(datos.monto_cobrar);
    const montoCodNeto = Math.max(0, Number((montoTotalDeseado - costoEnvio).toFixed(2)));

    await llenarMontoCOD(page, montoCodNeto);
    await page.waitForTimeout(700);

    // MODO DE PRUEBA: nos detenemos SIN presionar "DESCARGAR GUÍA" ni "FINALIZAR Y ENVIAR"
    if (modoPrueba) {
      const rutaCaptura = await guardarCapturaPrivada(page, ownerKey, 'prueba-forza');
      return {
        estado: 'prueba',
        captura: rutaCaptura,
        costo_envio: costoEnvio,
        monto_cod_neto: montoCodNeto,
      };
    }

    // MODO REAL: 1) DESCARGAR GUÍA  2) FINALIZAR Y ENVIAR
    const btnDescargarGuia = page.getByRole('button', { name: /DESCARGAR GU[IÍ]A/i }).first();
    await btnDescargarGuia.waitFor({ state: 'visible', timeout: 15000 });

    const promesaDescarga = page.waitForEvent('download', { timeout: 30000 });
    await btnDescargarGuia.click();
    const descarga = await promesaDescarga;

    const rutaTemporal = await descarga.path();
    const extension = rutaTemporal ? detectarExtensionArchivo(rutaTemporal) : '.pdf';
    const nombreSugerido = descarga.suggestedFilename ? descarga.suggestedFilename() : '';
    const codigoBase =
      nombreSugerido.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9-_]/g, '') ||
      `FORZA-${Date.now()}`;

    const carpetaGuiasUsuario = path.join(DIR_GUIAS_BASE, ownerKey);
    asegurarCarpeta(carpetaGuiasUsuario);

    const nombreArchivo = `${codigoBase}${extension}`;
    const rutaDestino = path.join(carpetaGuiasUsuario, nombreArchivo);
    await descarga.saveAs(rutaDestino);

    // Finalizar y enviar
    const btnFinalizar = page.getByRole('button', { name: /FINALIZAR Y ENVIAR/i }).first();
    if (await btnFinalizar.isVisible().catch(() => false)) {
      await btnFinalizar.click();
      await page.waitForTimeout(1500);

      const btnConfirmarModal = page
        .locator('button:has-text("Confirmar"), button:has-text("Aceptar"), button:has-text("Sí")')
        .last();
      if (await btnConfirmarModal.isVisible().catch(() => false)) {
        await btnConfirmarModal.click().catch(() => {});
        await page.waitForTimeout(1000);
      }
    }

    return {
      estado: 'creada',
      numero_transaccion: codigoBase,
      archivo_guia: `/api/archivos/guias/${nombreArchivo}`,
      costo_envio: costoEnvio,
      monto_cod_neto: montoCodNeto,
    };
  } catch (error) {
    let rutaCapturaError = error.captura || null;
    if (!rutaCapturaError && page && !page.isClosed()) {
      try {
        rutaCapturaError = await guardarCapturaPrivada(page, ownerKey, 'error-forza');
      } catch (_) {}
    }
    const errorFinal = new Error(limpiarMensajeError(error.message));
    errorFinal.captura = rutaCapturaError;
    throw errorFinal;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
    forzaEnUso = false;
  }
}

module.exports = {
  DIR_PERFIL_FORZA,
  crearGuia,
};
