/**
 * Servidor principal de "Guías autónomas" (Multi-usuario seguro · Fase 2).
 *
 * Seguridad y aislamiento por persona:
 * - Cada persona inicia sesión con su propio usuario y contraseña (hasheada con scrypt).
 * - El administrador puede crear, desactivar, cambiar clave o eliminar usuarios desde la app.
 * - Cada usuario ingresa sus propias credenciales de Cargo Expreso en su sesión privada
 *   y obtiene un BrowserContext aislado en Playwright.
 * - Las guías, capturas y PDFs pertenecen exclusivamente al usuario que los generó y
 *   solo se sirven mediante rutas protegidas por sesión.
 */

require('dotenv').config();

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const session = require('express-session');

const { analizarEnvioConIA } = require('./src/ia/deepseek');
const { validarGuia, normalizarEmpresa } = require('./src/validaciones/guiaValidator');
const {
  obtenerGuias,
  buscarDuplicadoReciente,
  guardarGuia,
} = require('./src/servicios/almacenamiento');
const usuariosService = require('./src/servicios/usuarios');
const { verificarCoberturaLocal } = require('./src/servicios/coberturaCargoExpreso');
const cargoExpreso = require('./src/portales/cargoExpreso');
const forza = require('./src/portales/forza');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Inicializamos usuarios.json (crea la cuenta "admin" la primera vez)
usuariosService.cargarUsuarios();

const NOMBRES_CAMPOS = {
  empresa: 'empresa (Forza o Cargo Expreso)',
  tipo_remitente: 'remitente (favorito u otra persona)',
  remitente_favorito: 'nombre exacto del remitente favorito',
  remitente_nombre: 'nombre del remitente',
  remitente_telefono: 'teléfono del remitente',
  remitente_direccion: 'dirección del remitente',
  remitente_ciudad: 'ciudad del remitente',
  nombre_destinatario: 'nombre del destinatario',
  telefono: 'teléfono',
  direccion: 'dirección',
  ciudad: 'ciudad',
  peso_kg: 'peso',
  monto_cobrar: 'monto a cobrar',
};

// Cabeceras básicas de seguridad HTTP
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    name: 'guias.sid',
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 12, // 12 horas
    },
  })
);

// Protección contra fuerza bruta en login: máx. 10 intentos fallidos por IP cada 15 minutos
const intentosLoginPorIP = new Map();
const MAX_INTENTOS_LOGIN = 10;
const VENTANA_BLOQUEO_MS = 15 * 60 * 1000;

function verificarLimiteLogin(ip) {
  const ahora = Date.now();
  const registro = intentosLoginPorIP.get(ip);
  if (!registro || ahora > registro.expiraEn) {
    return { bloqueado: false };
  }
  if (registro.conteo >= MAX_INTENTOS_LOGIN) {
    const minutosRestantes = Math.ceil((registro.expiraEn - ahora) / 60000);
    return { bloqueado: true, minutosRestantes };
  }
  return { bloqueado: false };
}

function registrarFalloLogin(ip) {
  const ahora = Date.now();
  const registro = intentosLoginPorIP.get(ip);
  if (!registro || ahora > registro.expiraEn) {
    intentosLoginPorIP.set(ip, { conteo: 1, expiraEn: ahora + VENTANA_BLOQUEO_MS });
  } else {
    registro.conteo += 1;
  }
}

function limpiarFallosLogin(ip) {
  intentosLoginPorIP.delete(ip);
}

/**
 * Middleware: exige sesión autenticada Y verifica que la cuenta siga activa en usuarios.json.
 * Si el administrador desactiva a una persona, queda bloqueada de inmediato.
 */
function requerirSesion(req, res, next) {
  if (!req.session || req.session.autenticado !== true || !req.session.usuario?.username) {
    return res.status(401).json({ error: 'No autorizado. Inicia sesión primero.' });
  }

  const usuarioActual = usuariosService.obtenerUsuarioActivo(req.session.usuario.username);
  if (!usuarioActual) {
    const userCerrado = req.session.usuario.username;
    cargoExpreso.cerrarSesionUsuario(userCerrado).catch(() => {});
    return req.session.destroy(() => {
      res.clearCookie('guias.sid');
      res.status(401).json({ error: 'Tu cuenta fue desactivada o eliminada.' });
    });
  }

  // Sincronizamos rol/nombre actualizados
  req.session.usuario = usuarioActual;
  return next();
}

/**
 * Middleware: permite el paso únicamente a usuarios con rol 'admin'.
 */
function requerirAdmin(req, res, next) {
  if (!req.session?.usuario || req.session.usuario.rol !== 'admin') {
    return res.status(403).json({ error: 'Solo el administrador puede realizar esta acción.' });
  }
  return next();
}

function resumirPortalActivo(portalActivo) {
  if (!portalActivo || !portalActivo.empresa) return null;
  return {
    empresa: portalActivo.empresa,
    usuario: portalActivo.usuario || '',
    modoPrueba: Boolean(portalActivo.modoPrueba),
  };
}

// ---------------------------------------------------------------------------
// Rutas de Autenticación
// ---------------------------------------------------------------------------

app.get('/api/auth/estado', (req, res) => {
  const tieneSesion = Boolean(req.session && req.session.autenticado && req.session.usuario?.username);
  const usuarioActivo = tieneSesion
    ? usuariosService.obtenerUsuarioActivo(req.session.usuario.username)
    : null;

  if (!usuarioActivo) {
    return res.json({
      autenticado: false,
      usuario: null,
      portalActivo: null,
      defaults: {
        modoPrueba: String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false',
      },
    });
  }

  req.session.usuario = usuarioActivo;
  return res.json({
    autenticado: true,
    usuario: usuarioActivo,
    portalActivo: resumirPortalActivo(req.session.portalActivo),
    remitenteFijo: req.session.remitenteFijo || null,
    defaults: {
      modoPrueba: String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false',
    },
  });
});

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'desconocida';
  const estadoLimite = verificarLimiteLogin(ip);
  if (estadoLimite.bloqueado) {
    return res.status(429).json({
      error: `Demasiados intentos fallidos. Espera ${estadoLimite.minutosRestantes} minuto(s) e intenta de nuevo.`,
    });
  }

  const username = typeof req.body?.username === 'string' ? req.body.username : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const usuarioValido = usuariosService.autenticarUsuario(username, password);
  if (!usuarioValido) {
    registrarFalloLogin(ip);
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos (o cuenta desactivada).' });
  }

  limpiarFallosLogin(ip);

  // Regeneramos el ID de sesión para prevenir fijación de sesión
  req.session.regenerate((err) => {
    if (err) {
      return res.status(500).json({ error: 'No se pudo iniciar la sesión.' });
    }

    req.session.autenticado = true;
    req.session.usuario = usuarioValido;
    req.session.portalActivo = null;
    req.session.historialChat = [];

    return res.json({
      ok: true,
      usuario: usuarioValido,
      portalActivo: null,
      defaults: {
        modoPrueba: String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false',
      },
    });
  });
});

app.post('/api/auth/logout', (req, res) => {
  const username = req.session?.usuario?.username;
  if (username) {
    cargoExpreso.cerrarSesionUsuario(username).catch(() => {});
  }

  req.session.destroy(() => {
    res.clearCookie('guias.sid');
    res.json({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// Rutas de Selección de Empresa y Credenciales del Portal (por usuario)
// ---------------------------------------------------------------------------

app.post('/api/portal/seleccionar', requerirSesion, (req, res) => {
  const empresa = normalizarEmpresa(req.body?.empresa);
  if (!empresa) {
    return res.status(400).json({ error: 'Selecciona una empresa válida (Cargo Expreso o Forza).' });
  }

  const ownerKey = req.session.usuario.username;
  const usuarioPortal = typeof req.body?.usuario === 'string' ? req.body.usuario.trim() : '';
  const clavePortal = typeof req.body?.clave === 'string' ? req.body.clave : '';
  const modoPrueba =
    typeof req.body?.modoPrueba === 'boolean'
      ? req.body.modoPrueba
      : String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false';

  if (empresa === 'cargo_expreso') {
    if (!usuarioPortal || !clavePortal) {
      return res.status(400).json({
        error: 'Ingresa tu correo y contraseña de tu portal de Cargo Expreso.',
      });
    }

    req.session.portalActivo = {
      empresa: 'cargo_expreso',
      usuario: usuarioPortal,
      clave: clavePortal,
      modoPrueba,
    };

    // Pre-calentamos el BrowserContext exclusivo de este usuario
    cargoExpreso.precalentarSesion(ownerKey, usuarioPortal, clavePortal);
  } else {
    req.session.portalActivo = {
      empresa: 'forza',
      usuario: usuarioPortal,
      clave: clavePortal,
      modoPrueba,
    };
  }

  req.session.historialChat = [];

  return res.json({
    ok: true,
    portalActivo: resumirPortalActivo(req.session.portalActivo),
  });
});

// ---------------------------------------------------------------------------
// Rutas de Administración de Usuarios (solo rol 'admin')
// ---------------------------------------------------------------------------

app.get('/api/admin/usuarios', requerirSesion, requerirAdmin, (req, res) => {
  res.json({ usuarios: usuariosService.listarUsuarios() });
});

app.post('/api/admin/usuarios', requerirSesion, requerirAdmin, (req, res) => {
  try {
    const nuevo = usuariosService.crearUsuario({
      username: req.body?.username,
      nombre: req.body?.nombre,
      password: req.body?.password,
      rol: req.body?.rol,
    });
    return res.status(201).json({ ok: true, usuario: nuevo });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.patch('/api/admin/usuarios/:username', requerirSesion, requerirAdmin, (req, res) => {
  try {
    const actualizado = usuariosService.actualizarUsuario(req.params.username, {
      activo: req.body?.activo,
      nombre: req.body?.nombre,
      password: req.body?.password,
    });
    // Si se desactivó el usuario, cerramos inmediatamente su navegador en Cargo Expreso
    if (actualizado.activo === false) {
      cargoExpreso.cerrarSesionUsuario(actualizado.username).catch(() => {});
    }
    return res.json({ ok: true, usuario: actualizado });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/usuarios/:username', requerirSesion, requerirAdmin, (req, res) => {
  try {
    const target = usuariosService.normalizarUsername(req.params.username);
    if (target === req.session.usuario.username) {
      return res.status(400).json({ error: 'No puedes eliminar tu propia cuenta mientras estás conectado.' });
    }
    usuariosService.eliminarUsuario(target);
    cargoExpreso.cerrarSesionUsuario(target).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Rutas protegidas de archivos privados (capturas y PDFs por usuario)
// ---------------------------------------------------------------------------

app.get('/api/archivos/capturas/:archivo', requerirSesion, (req, res) => {
  const nombreSeguro = path.basename(req.params.archivo);
  const ownerKey = req.session.usuario.username;
  const rutaArchivo = path.join(cargoExpreso.DIR_CAPTURAS_BASE, ownerKey, nombreSeguro);

  if (!fs.existsSync(rutaArchivo)) {
    return res.status(404).json({ error: 'Captura no encontrada.' });
  }
  return res.sendFile(rutaArchivo);
});

app.get('/api/archivos/guias/:archivo', requerirSesion, (req, res) => {
  const nombreSeguro = path.basename(req.params.archivo);
  const ownerKey = req.session.usuario.username;
  const rutaArchivo = path.join(cargoExpreso.DIR_GUIAS_BASE, ownerKey, nombreSeguro);

  if (!fs.existsSync(rutaArchivo)) {
    return res.status(404).json({ error: 'Archivo de guía no encontrado.' });
  }
  return res.sendFile(rutaArchivo);
});

// ---------------------------------------------------------------------------
// Rutas protegidas del Chat y Guías (aisladas por usuario)
// ---------------------------------------------------------------------------

app.post('/api/chat/reiniciar', requerirSesion, (req, res) => {
  req.session.historialChat = [];
  res.json({ ok: true });
});

app.post('/api/chat/remitente-fijo', requerirSesion, (req, res) => {
  if (!req.body || req.body.limpiar === true || !req.body.tipo_remitente) {
    req.session.remitenteFijo = null;
    return res.json({ ok: true, remitenteFijo: null });
  }
  const rem = {
    tipo_remitente: req.body.tipo_remitente,
    remitente_favorito: req.body.remitente_favorito || '',
    remitente_nombre: req.body.remitente_nombre || '',
    remitente_telefono: req.body.remitente_telefono || '',
    remitente_direccion: req.body.remitente_direccion || '',
    remitente_ciudad: req.body.remitente_ciudad || '',
  };
  req.session.remitenteFijo = rem;
  return res.json({ ok: true, remitenteFijo: rem });
});

app.post('/api/chat', requerirSesion, async (req, res) => {
  try {
    const mensajeUsuario = typeof req.body?.mensaje === 'string' ? req.body.mensaje.trim() : '';
    if (!mensajeUsuario) {
      return res.status(400).json({ error: 'Escribe los datos del envío antes de enviar.' });
    }

    if (!Array.isArray(req.session.historialChat)) {
      req.session.historialChat = [];
    }

    req.session.historialChat.push({ role: 'user', content: mensajeUsuario });
    if (req.session.historialChat.length > 20) {
      req.session.historialChat = req.session.historialChat.slice(-20);
    }

    const empresaActiva = req.session.portalActivo?.empresa || null;
    const remitenteFijo = req.session.remitenteFijo || null;
    const resultadoIA = await analizarEnvioConIA(
      req.session.historialChat,
      empresaActiva,
      remitenteFijo
    );

    // Verificar cobertura en cuanto el usuario proporcione la ciudad (incluso si faltan otros datos)
    const empresaParaCobertura = resultadoIA.datos.empresa || empresaActiva;
    const ciudadIngresada =
      typeof resultadoIA.datos.ciudad === 'string' ? resultadoIA.datos.ciudad.trim() : '';

    if (empresaParaCobertura === 'cargo_expreso' && ciudadIngresada) {
      let cobertura = verificarCoberturaLocal(ciudadIngresada);
      if (cobertura.estado === 'desconocido') {
        cobertura = await Promise.race([
          cargoExpreso.verificarCoberturaEnPortal(req.session.usuario.username, ciudadIngresada),
          new Promise((resolve) => setTimeout(() => resolve({ estado: 'desconocido' }), 4000)),
        ]);
      }

      if (cobertura.estado === 'sin_cobertura') {
        const mensajeSinCobertura =
          `⚠️ ${cobertura.motivo || `Cargo Expreso no tiene cobertura en "${ciudadIngresada}".`}\n` +
          'No se generará la guía para no perder tiempo. Indícame otra ciudad/agencia cercana de Cargo Expreso o cambia a Forza.';

        req.session.historialChat.push({
          role: 'assistant',
          content: JSON.stringify({
            ...resultadoIA.datos,
            ciudad: null,
            pregunta: mensajeSinCobertura,
          }),
        });

        return res.json({
          tipo: 'error_validacion',
          mensaje: mensajeSinCobertura,
          errores: [cobertura.motivo || 'Sin cobertura en Cargo Expreso.'],
          datos: { ...resultadoIA.datos, ciudad: null },
        });
      }
    }

    if (resultadoIA.camposFaltantes.length > 0) {
      const listaFaltantes = resultadoIA.camposFaltantes
        .map((campo) => NOMBRES_CAMPOS[campo] || campo)
        .join(', ');

      const textoPregunta =
        resultadoIA.pregunta ||
        `Me faltan estos datos para completar la guía: ${listaFaltantes}. ¿Me los indicas, por favor?`;

      req.session.historialChat.push({
        role: 'assistant',
        content: JSON.stringify({ ...resultadoIA.datos, pregunta: textoPregunta }),
      });

      return res.json({
        tipo: 'pregunta',
        mensaje: textoPregunta,
        camposFaltantes: resultadoIA.camposFaltantes,
        datosParciales: resultadoIA.datos,
      });
    }

    const validacion = validarGuia(resultadoIA.datos);
    if (!validacion.valido) {
      const mensajeError = `Tengo casi todo listo, pero necesito corregir estos datos:\n• ${validacion.errores.join('\n• ')}`;

      req.session.historialChat.push({
        role: 'assistant',
        content: JSON.stringify({ ...resultadoIA.datos, pregunta: mensajeError }),
      });

      return res.json({
        tipo: 'error_validacion',
        mensaje: mensajeError,
        errores: validacion.errores,
        datos: resultadoIA.datos,
      });
    }

    req.session.historialChat.push({
      role: 'assistant',
      content: JSON.stringify({ ...validacion.datosLimpios, pregunta: null }),
    });

    return res.json({
      tipo: 'resumen',
      mensaje:
        'Listo, revisa los datos de la guía. Presiona Confirmar para procesarla o Editar para corregir algo.',
      datos: validacion.datosLimpios,
    });
  } catch (error) {
    console.error('Error en POST /api/chat:', error.message);
    return res.status(500).json({
      error: 'Ocurrió un problema al procesar el mensaje con la IA. Intenta de nuevo.',
      detalle: error.message,
    });
  }
});

app.post('/api/guias/validar', requerirSesion, (req, res) => {
  const validacion = validarGuia(req.body);
  if (!validacion.valido) {
    return res.status(400).json({ ok: false, errores: validacion.errores });
  }
  if (validacion.datosLimpios.empresa === 'cargo_expreso') {
    const cobertura = verificarCoberturaLocal(validacion.datosLimpios.ciudad);
    if (cobertura.estado === 'sin_cobertura') {
      return res.status(400).json({
        ok: false,
        errores: [cobertura.motivo || `Cargo Expreso no tiene cobertura en "${validacion.datosLimpios.ciudad}".`],
      });
    }
  }
  return res.json({ ok: true, datos: validacion.datosLimpios });
});

// Trabajos de guías en segundo plano (permite confirmar sin bloquear el chat)
const trabajosGuias = new Map();

function limpiarTrabajosAntiguos() {
  const limite = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, trabajo] of trabajosGuias.entries()) {
    if (trabajo.creadoEn < limite && trabajo.estado !== 'procesando') {
      trabajosGuias.delete(id);
    }
  }
}

function extraerRemitenteDeDatos(datos) {
  if (!datos || !datos.tipo_remitente) return null;
  if (datos.tipo_remitente === 'favorito' && datos.remitente_favorito) {
    return {
      tipo_remitente: 'favorito',
      remitente_favorito: datos.remitente_favorito,
      remitente_nombre: '',
      remitente_telefono: '',
      remitente_direccion: '',
      remitente_ciudad: '',
    };
  }
  if (datos.tipo_remitente === 'otra_persona' && datos.remitente_nombre) {
    return {
      tipo_remitente: 'otra_persona',
      remitente_favorito: '',
      remitente_nombre: datos.remitente_nombre,
      remitente_telefono: datos.remitente_telefono || '',
      remitente_direccion: datos.remitente_direccion || '',
      remitente_ciudad: datos.remitente_ciudad || '',
    };
  }
  return null;
}

function hayTrabajoActivoDuplicado(ownerKey, telefono, montoCobrar) {
  for (const trabajo of trabajosGuias.values()) {
    if (
      trabajo.ownerKey === ownerKey &&
      trabajo.estado === 'procesando' &&
      trabajo.datos.telefono === telefono &&
      Number(trabajo.datos.monto_cobrar) === Number(montoCobrar)
    ) {
      return trabajo;
    }
  }
  return null;
}

app.post('/api/guias/encolar', requerirSesion, (req, res) => {
  limpiarTrabajosAntiguos();

  const validacion = validarGuia(req.body);
  if (!validacion.valido) {
    return res.status(400).json({ ok: false, errores: validacion.errores });
  }

  const ownerKey = req.session.usuario.username;
  const datosLimpios = validacion.datosLimpios;

  const duplicado = buscarDuplicadoReciente(
    datosLimpios.telefono,
    datosLimpios.monto_cobrar,
    10,
    ownerKey
  );
  if (duplicado) {
    return res.status(409).json({
      ok: false,
      error: `Posible duplicado detectado: ya creaste la guía ${duplicado.id} (${duplicado.estado}) con el teléfono ${datosLimpios.telefono} y monto L. ${datosLimpios.monto_cobrar} en los últimos 10 minutos.`,
    });
  }

  const trabajoDuplicado = hayTrabajoActivoDuplicado(
    ownerKey,
    datosLimpios.telefono,
    datosLimpios.monto_cobrar
  );
  if (trabajoDuplicado) {
    return res.status(409).json({
      ok: false,
      error: `Ya hay una guía en proceso para el teléfono ${datosLimpios.telefono} con monto L. ${datosLimpios.monto_cobrar}.`,
    });
  }

  let portalSnapshot = null;
  if (datosLimpios.empresa === 'cargo_expreso') {
    const portalSesion =
      req.session.portalActivo && req.session.portalActivo.empresa === 'cargo_expreso'
        ? req.session.portalActivo
        : null;
    if (!portalSesion) {
      return res.status(400).json({
        ok: false,
        error: 'Primero configura tus credenciales de Cargo Expreso en el botón "Empresa".',
      });
    }
    portalSnapshot = {
      usuario: portalSesion.usuario,
      clave: portalSesion.clave,
      modoPrueba: portalSesion.modoPrueba,
    };
  } else if (datosLimpios.empresa === 'forza') {
    const portalSesion =
      req.session.portalActivo && req.session.portalActivo.empresa === 'forza'
        ? req.session.portalActivo
        : null;
    portalSnapshot = {
      modoPrueba: portalSesion
        ? portalSesion.modoPrueba !== false
        : String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false',
    };
  }

  // Guardamos automáticamente el último remitente usado para que las siguientes guías sean en 1 paso
  const remitenteUsado = extraerRemitenteDeDatos(datosLimpios);
  if (remitenteUsado) {
    req.session.remitenteFijo = remitenteUsado;
  }

  // Reiniciamos el chat inmediatamente para que el usuario pueda pegar la siguiente guía sin esperar
  req.session.historialChat = [];

  const trabajoId = `TRB-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const trabajo = {
    id: trabajoId,
    ownerKey,
    estado: 'procesando',
    datos: datosLimpios,
    guia: null,
    error: null,
    captura: null,
    creadoEn: Date.now(),
  };
  trabajosGuias.set(trabajoId, trabajo);

  // Ejecución en segundo plano (Cargo Expreso corre hasta 2 en paralelo por usuario)
  (async () => {
    try {
      let resultadoPortal = null;
      if (datosLimpios.empresa === 'cargo_expreso') {
        resultadoPortal = await cargoExpreso.crearGuia(datosLimpios, {
          ownerKey,
          usuario: portalSnapshot.usuario,
          clave: portalSnapshot.clave,
          modoPrueba: portalSnapshot.modoPrueba,
        });
      } else if (datosLimpios.empresa === 'forza') {
        resultadoPortal = await forza.crearGuia(datosLimpios, {
          ownerKey,
          modoPrueba: portalSnapshot.modoPrueba,
        });
      } else {
        resultadoPortal = { estado: 'simulada' };
      }

      const guiaGuardada = guardarGuia(datosLimpios, {
        ...resultadoPortal,
        propietario: ownerKey,
      });
      trabajo.estado = 'completado';
      trabajo.guia = guiaGuardada;
    } catch (error) {
      console.error(`[${datosLimpios.empresa}][${ownerKey}] Error en trabajo ${trabajoId}:`, error.message);
      trabajo.estado = 'error';
      trabajo.error = error.message || 'No se pudo completar la guía en el portal.';
      trabajo.captura = error.captura || null;
    }
  })();

  return res.status(202).json({
    ok: true,
    trabajoId,
    estado: 'procesando',
    remitenteFijo: req.session.remitenteFijo || null,
  });
});

app.get('/api/guias/trabajos/:id', requerirSesion, (req, res) => {
  const trabajo = trabajosGuias.get(req.params.id);
  if (!trabajo || trabajo.ownerKey !== req.session.usuario.username) {
    return res.status(404).json({ error: 'Trabajo no encontrado.' });
  }
  return res.json({
    id: trabajo.id,
    estado: trabajo.estado,
    guia: trabajo.guia,
    error: trabajo.error,
    captura: trabajo.captura,
  });
});

app.post('/api/guias/confirmar', requerirSesion, async (req, res) => {
  const validacion = validarGuia(req.body);
  if (!validacion.valido) {
    return res.status(400).json({ ok: false, errores: validacion.errores });
  }

  const ownerKey = req.session.usuario.username;
  const datosLimpios = validacion.datosLimpios;

  // Verificación anti-duplicados solo dentro de las guías de este mismo usuario
  const duplicado = buscarDuplicadoReciente(
    datosLimpios.telefono,
    datosLimpios.monto_cobrar,
    10,
    ownerKey
  );
  if (duplicado) {
    return res.status(409).json({
      ok: false,
      error: `Posible duplicado detectado: ya creaste la guía ${duplicado.id} (${duplicado.estado}) con el teléfono ${datosLimpios.telefono} y monto L. ${datosLimpios.monto_cobrar} en los últimos 10 minutos.`,
    });
  }

  if (datosLimpios.empresa === 'cargo_expreso') {
    const portalSesion =
      req.session.portalActivo && req.session.portalActivo.empresa === 'cargo_expreso'
        ? req.session.portalActivo
        : null;

    if (!portalSesion) {
      return res.status(400).json({
        ok: false,
        error: 'Primero configura tus credenciales de Cargo Expreso en el botón "Empresa".',
      });
    }

    try {
      const resultadoPortal = await cargoExpreso.crearGuia(datosLimpios, {
        ownerKey,
        usuario: portalSesion.usuario,
        clave: portalSesion.clave,
        modoPrueba: portalSesion.modoPrueba,
      });

      const guiaGuardada = guardarGuia(datosLimpios, {
        ...resultadoPortal,
        propietario: ownerKey,
      });
      req.session.historialChat = [];

      return res.status(201).json({
        ok: true,
        guia: guiaGuardada,
        resultadoPortal,
      });
    } catch (error) {
      console.error(`[Cargo Expreso][${ownerKey}] Error:`, error.message);
      return res.status(500).json({
        ok: false,
        error: error.message || 'No se pudo completar la guía en Cargo Expreso.',
        captura: error.captura || null,
      });
    }
  }

  if (datosLimpios.empresa === 'forza') {
    const portalSesion =
      req.session.portalActivo && req.session.portalActivo.empresa === 'forza'
        ? req.session.portalActivo
        : null;

    const modoPruebaForza = portalSesion
      ? portalSesion.modoPrueba !== false
      : String(process.env.MODO_PRUEBA ?? 'true').toLowerCase() !== 'false';

    try {
      const resultadoPortal = await forza.crearGuia(datosLimpios, {
        ownerKey,
        modoPrueba: modoPruebaForza,
      });

      const guiaGuardada = guardarGuia(datosLimpios, {
        ...resultadoPortal,
        propietario: ownerKey,
      });
      req.session.historialChat = [];

      return res.status(201).json({
        ok: true,
        guia: guiaGuardada,
        resultadoPortal,
      });
    } catch (error) {
      console.error(`[Forza][${ownerKey}] Error:`, error.message);
      return res.status(500).json({
        ok: false,
        error: error.message || 'No se pudo completar la guía en Forza.',
        captura: error.captura || null,
      });
    }
  }

  const guiaGuardada = guardarGuia(datosLimpios, {
    estado: 'simulada',
    propietario: ownerKey,
  });
  req.session.historialChat = [];

  return res.status(201).json({ ok: true, guia: guiaGuardada });
});

// Cada persona ve únicamente sus propias guías
app.get('/api/guias', requerirSesion, (req, res) => {
  const ownerKey = req.session.usuario.username;
  res.json({ guias: obtenerGuias(ownerKey) });
});

function obtenerIPsLocales() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const nombre of Object.keys(interfaces)) {
    for (const iface of interfaces[nombre] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log('====================================================');
    console.log('  Guías autónomas (Multi-usuario seguro) iniciado');
    console.log(`  En esta PC:      http://localhost:${PORT}`);
    const ips = obtenerIPsLocales();
    if (ips.length > 0) {
      ips.forEach((ip) => console.log(`  En tu celular:   http://${ip}:${PORT}`));
    }
    console.log('====================================================');
  });
}

module.exports = app;
