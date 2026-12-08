// ============================================
// Buzón de sugerencias — API
//
//   POST   /api/sugerencias            guarda un mensaje (público, desde el sitio)
//   GET    /api/sugerencias            lista los mensajes (requiere contraseña)
//   DELETE /api/sugerencias?id=...     borra un mensaje   (requiere contraseña)
//
// Los mensajes se guardan como archivos JSON privados en Vercel Blob.
// La contraseña es la variable de entorno BUZON_CLAVE (en Vercel) y se
// envía en el encabezado "x-buzon-clave".
// ============================================

import { put, list, get, del } from '@vercel/blob';
import { createHash, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sugerencias/';
const TIPOS = ['Sugerencia', 'Comentario', 'Queja', 'Felicitación'];
const MAX_LISTADO = 500;

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (req.method === 'POST') return await recibir(req, res);
        if (req.method === 'GET') return await listar(req, res);
        if (req.method === 'DELETE') return await borrar(req, res);
        res.setHeader('Allow', 'GET, POST, DELETE');
        return res.status(405).json({ ok: false, error: 'Método no permitido' });
    } catch (err) {
        console.error('Buzón:', err);
        return res.status(500).json({ ok: false, error: 'Error del servidor' });
    }
}

// ---------- Recibir un mensaje ----------

async function recibir(req, res) {
    const body = leerCuerpo(req);

    // Trampa para bots: si llenaron el campo oculto, fingimos éxito
    if (body._honey) return res.status(200).json({ ok: true });

    const mensaje = texto(body.mensaje, 2000);
    const nombre = texto(body.nombre, 100);
    const email = texto(body.email, 150);
    const tipo = TIPOS.includes(body.tipo) ? body.tipo : 'Sugerencia';

    if (!mensaje) {
        return res.status(400).json({ ok: false, error: 'El mensaje está vacío' });
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ ok: false, error: 'Correo no válido' });
    }

    const registro = {
        fecha: new Date().toISOString(),
        tipo,
        nombre,
        email,
        mensaje,
        idioma: body.idioma === 'en' ? 'en' : 'es'
    };

    const archivo = `${PREFIX}${registro.fecha.replace(/[:.]/g, '-')}.json`;
    await put(archivo, JSON.stringify(registro), {
        access: 'private',
        addRandomSuffix: true,
        contentType: 'application/json'
    });

    return res.status(200).json({ ok: true });
}

// ---------- Listar mensajes (con contraseña) ----------

async function listar(req, res) {
    if (!claveCorrecta(req)) {
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    }

    const blobs = [];
    let cursor;
    do {
        const pagina = await list({ prefix: PREFIX, cursor, limit: 1000 });
        blobs.push(...pagina.blobs);
        cursor = pagina.hasMore ? pagina.cursor : undefined;
    } while (cursor);

    blobs.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
    const recientes = blobs.slice(0, MAX_LISTADO);

    // Lee los archivos en tandas para no saturar
    const items = [];
    for (let i = 0; i < recientes.length; i += 25) {
        const tanda = await Promise.all(recientes.slice(i, i + 25).map(leerMensaje));
        items.push(...tanda.filter(Boolean));
    }

    return res.status(200).json({ ok: true, total: blobs.length, items });
}

async function leerMensaje(blob) {
    try {
        const r = await get(blob.pathname, { access: 'private', useCache: false });
        if (!r || r.statusCode !== 200 || !r.stream) return null;
        const datos = JSON.parse(await new Response(r.stream).text());
        return { id: blob.pathname, ...datos };
    } catch (err) {
        console.error('Buzón: no se pudo leer', blob.pathname, err);
        return null;
    }
}

// ---------- Borrar un mensaje (con contraseña) ----------

async function borrar(req, res) {
    if (!claveCorrecta(req)) {
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
    }
    const id = String((req.query && req.query.id) || '');
    if (!id.startsWith(PREFIX) || id.includes('..') || !id.endsWith('.json')) {
        return res.status(400).json({ ok: false, error: 'Mensaje no válido' });
    }
    await del(id);
    return res.status(200).json({ ok: true });
}

// ---------- Utilidades ----------

function claveCorrecta(req) {
    const esperada = process.env.BUZON_CLAVE || '';
    if (!esperada) return false;
    const dada = String(req.headers['x-buzon-clave'] || '');
    // Compara en tiempo constante
    const a = createHash('sha256').update(esperada).digest();
    const b = createHash('sha256').update(dada).digest();
    return timingSafeEqual(a, b);
}

function leerCuerpo(req) {
    let body = req.body;
    if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
    }
    return body && typeof body === 'object' ? body : {};
}

function texto(valor, max) {
    return typeof valor === 'string' ? valor.trim().slice(0, max) : '';
}
