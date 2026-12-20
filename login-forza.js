/**
 * Script manual para iniciar sesión en Forza Delivery Express usando Chrome real
 * y guardar la sesión en el perfil persistente ./perfiles/forza.
 *
 * Uso:
 *   node login-forza.js
 *
 * 1. Se abrirá Google Chrome en https://portal.forzadelivery.com/
 * 2. Resuelve manualmente la verificación de Cloudflare (si aparece) e inicia sesión.
 * 3. Cuando veas tu dashboard de Forza, cierra la ventana de Chrome.
 *    La sesión quedará guardada en ./perfiles/forza para crear guías automáticamente.
 */

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const URL_FORZA = 'https://portal.forzadelivery.com/';
const DIR_PERFIL_FORZA = path.join(__dirname, 'perfiles', 'forza');

async function main() {
  if (!fs.existsSync(DIR_PERFIL_FORZA)) {
    fs.mkdirSync(DIR_PERFIL_FORZA, { recursive: true });
  }

  console.log('====================================================');
  console.log('  Inicio de sesión manual en Forza Delivery Express');
  console.log(`  Perfil guardado en: ${DIR_PERFIL_FORZA}`);
  console.log('====================================================');
  console.log('1. Resuelve la verificación de Cloudflare si aparece.');
  console.log('2. Inicia sesión en tu cuenta de Forza hasta ver el dashboard.');
  console.log('3. Cierra la ventana de Chrome cuando termines.');
  console.log('');

  const context = await chromium.launchPersistentContext(DIR_PERFIL_FORZA, {
    channel: 'chrome',
    headless: false,
    viewport: null,
  });

  const page = context.pages()[0] || (await context.newPage());
  await page.goto(URL_FORZA, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});

  // Opcional: si hay credenciales en .env y aparece el formulario de login (sin Cloudflare),
  // las prellenamos para ahorrarte escribirlas, pero tú haces el envío/verificación.
  const forzaUser = (process.env.FORZA_USER || '').trim();
  const forzaPass = process.env.FORZA_PASSWORD || '';

  if (forzaUser && forzaPass) {
    const intentarPrellenar = async () => {
      try {
        if (page.isClosed()) return;
        const titulo = await page.title().catch(() => '');
        if (/just a moment|attention required|cloudflare/i.test(titulo)) return;

        const inputEmail = page
          .locator('input[type="email"], input[name*="email" i], input[name*="user" i]')
          .first();
        const inputPass = page.locator('input[type="password"]').first();

        if (
          (await inputEmail.isVisible().catch(() => false)) &&
          (await inputPass.isVisible().catch(() => false))
        ) {
          const valEmail = await inputEmail.inputValue().catch(() => '');
          const valPass = await inputPass.inputValue().catch(() => '');
          if (!valEmail) await inputEmail.fill(forzaUser).catch(() => {});
          if (!valPass) await inputPass.fill(forzaPass).catch(() => {});
        }
      } catch (_) {}
    };

    page.on('load', () => {
      intentarPrellenar();
    });
    await intentarPrellenar();
  }

  await new Promise((resolve) => {
    context.on('close', resolve);
  });

  console.log('Ventana cerrada. Tu sesión de Forza quedó guardada en ./perfiles/forza.');
}

main().catch((err) => {
  console.error('Error al abrir Chrome para Forza:', err.message);
  process.exit(1);
});
