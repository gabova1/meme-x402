import 'dotenv/config';
import express from 'express';
import { routeAwarePaymentMiddleware } from '@armory-sh/middleware-express-v4';

// ─── Config ──────────────────────────────────────────────────────────────────

const PORT           = process.env.PORT           || 3000;
const PAY_TO_ADDRESS = process.env.PAY_TO_ADDRESS;
const FACILITATOR_URL= process.env.FACILITATOR_URL || 'https://x402.org/facilitator';
const NETWORK        = process.env.NETWORK         || 'eip155:8453';

// USDC-адреса по сети
const USDC_ASSET =
  NETWORK === 'eip155:84532'
    ? '0x036CbD53842c5426634e7929541eC2318f3dCF7e'  // Base Sepolia USDC
    : '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // Base Mainnet USDC

// 0.001 USDC (6 decimals) → 1000 atomic units
const PRICE_ATOMIC = '1000';
const PRICE_HUMAN  = '0.001';

const MEMEGEN_BASE = 'https://api.memegen.link';

// ─── Startup validation ───────────────────────────────────────────────────────

if (!PAY_TO_ADDRESS || PAY_TO_ADDRESS === '0xYourBybitWeb3WalletAddressHere') {
  console.error('[ERROR] PAY_TO_ADDRESS не задан в .env');
  console.error('        Вставь адрес своего Bybit Web3 Wallet (Base-сеть).');
  process.exit(1);
}

// ─── Text encoding для memegen.link ──────────────────────────────────────────

/**
 * Кодирует строку в формат, принимаемый memegen.link:
 *   - пробелы            → '_'
 *   - буквальный '_'     → '__'
 *   - буквальный '-'     → '--'
 *   - '?'                → '~q'
 *   - '&'                → '~a'
 *   - '%'                → '~p'
 *   - '#'                → '~h'
 *   - '/'                → '~s'
 *   - '\'                → '~b'
 *   - '<'                → '~l'
 *   - '>'                → '~g'
 *   - '"'                → "''"  (два одиночных апострофа)
 *   - '\n'               → '~n'
 *
 * Пустая строка → '_' (плейсхолдер пустой строки для memegen)
 */
function encodeMemeText(text) {
  if (!text || text.trim() === '') return '_';

  return text
    .replace(/_/g,  '__')   // сначала экранируем существующие '_'
    .replace(/-/g,  '--')   // экранируем существующие '-'
    .replace(/\?/g, '~q')
    .replace(/&/g,  '~a')
    .replace(/%/g,  '~p')
    .replace(/#/g,  '~h')
    .replace(/\//g, '~s')
    .replace(/\\/g, '~b')
    .replace(/</g,  '~l')
    .replace(/>/g,  '~g')
    .replace(/"/g,  "''")
    .replace(/\n/g, '~n')
    .replace(/ /g,  '_');  // пробелы в конце
}

/**
 * Формирует URL изображения на memegen.link.
 * Если top/bottom пустые, используем плейсхолдер '_'.
 *
 * Пример:
 *   buildMemeUrl('fry', 'Not sure if', 'this is a meme')
 *   → 'https://api.memegen.link/images/fry/Not_sure_if/this_is_a_meme.png'
 */
function buildMemeUrl(template, top, bottom) {
  const t   = encodeMemeText(top);
  const b   = encodeMemeText(bottom);
  const tmpl = encodeURIComponent(template.toLowerCase().trim());
  return `${MEMEGEN_BASE}/images/${tmpl}/${t}/${b}.png`;
}

/**
 * Формирует ключ кэша из параметров запроса.
 * Нормализуем к lowercase и trim, чтобы 'Fry' и 'fry' давали один ключ.
 */
function buildCacheKey(template, top, bottom) {
  return `${template.toLowerCase().trim()}|${(top || '').trim().toLowerCase()}|${(bottom || '').trim().toLowerCase()}`;
}

// ─── In-memory cache (TTL 1 hour) ────────────────────────────────────────────

const cache     = new Map(); // key → { buffer: Buffer, contentType: string, expiresAt: number }
const CACHE_TTL = 60 * 60 * 1000; // 1 час

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) { cache.delete(key); return null; }
  return entry;
}

function setCache(key, buffer, contentType) {
  cache.set(key, { buffer, contentType, expiresAt: Date.now() + CACHE_TTL });
}

// ─── Memegen helper ───────────────────────────────────────────────────────────

/**
 * Загружает PNG-изображение с memegen.link и возвращает Buffer.
 * Пробрасывает структурированные ошибки с .status и .code.
 */
async function fetchMemeImage(template, top, bottom) {
  const url = buildMemeUrl(template, top, bottom);

  let response;
  try {
    response = await fetch(url, {
      headers: { 'Accept': 'image/png,image/*,*/*' },
      signal:  AbortSignal.timeout(10000), // 10 сек
    });
  } catch (err) {
    if (err.name === 'TimeoutError') {
      throw { status: 504, code: 'UPSTREAM_TIMEOUT',
              message: 'memegen.link не ответил вовремя. Попробуй ещё раз.' };
    }
    throw { status: 502, code: 'UPSTREAM_UNREACHABLE',
            message: 'Не удалось подключиться к memegen.link.' };
  }

  if (response.status === 404) {
    throw {
      status:  404,
      code:    'TEMPLATE_NOT_FOUND',
      message: `Шаблон «${template}» не найден. Проверь список: ${MEMEGEN_BASE}/templates/`,
    };
  }

  if (response.status === 414) {
    throw { status: 422, code: 'TEXT_TOO_LONG',
            message: 'Текст слишком длинный (максимум 200 символов на строку).' };
  }

  if (response.status === 422) {
    throw { status: 422, code: 'INVALID_PARAMS',
            message: 'Неверные параметры шаблона или текста.' };
  }

  if (!response.ok) {
    throw { status: 502, code: 'UPSTREAM_ERROR',
            message: `memegen.link вернул HTTP ${response.status}` };
  }

  const contentType = response.headers.get('content-type') || 'image/png';
  const arrayBuffer = await response.arrayBuffer();
  const buffer      = Buffer.from(arrayBuffer);

  return { buffer, contentType };
}

// ─── Список популярных шаблонов (кэшируется при старте) ──────────────────────

let templatesCache     = null;
let templatesCacheTime = 0;
const TEMPLATES_TTL    = 24 * 60 * 60 * 1000; // 24 часа

async function getTemplates() {
  if (templatesCache && Date.now() - templatesCacheTime < TEMPLATES_TTL) {
    return templatesCache;
  }
  try {
    const res = await fetch(`${MEMEGEN_BASE}/templates/`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    templatesCache    = await res.json();
    templatesCacheTime = Date.now();
    return templatesCache;
  } catch {
    // Если не удалось — возвращаем кэш (даже устаревший) или null
    return templatesCache;
  }
}

// ─── Express app ──────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());

// ─── Payment middleware (только для /api/meme) ────────────────────────────────

app.use(
  routeAwarePaymentMiddleware({
    perRouteConfig: {
      '/api/meme': {
        facilitatorUrl: FACILITATOR_URL,
        requirements: {
          scheme:            'exact',
          network:           NETWORK,
          amount:            PRICE_ATOMIC,
          asset:             USDC_ASSET,
          payTo:             PAY_TO_ADDRESS,
          maxTimeoutSeconds: 300,
          extra:             {},
        },
      },
    },
  })
);

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check
app.get('/health', (_req, res) => {
  res.json({
    status:  'ok',
    service: 'meme-x402',
    time:    new Date().toISOString(),
    network: NETWORK,
    payTo:   PAY_TO_ADDRESS,
    cache: {
      memes:     cache.size,
      ttl_sec:   CACHE_TTL / 1000,
    },
  });
});

// x402 Discovery metadata
app.get('/.well-known/x402', (_req, res) => {
  res.json({
    version:     '1',
    service:     'Meme Generator API',
    description: 'Generate memes from templates',
    category:    'Media',
    endpoints: [
      {
        path:        '/api/meme',
        method:      'GET',
        description: 'Генерирует PNG-мем по шаблону и тексту',
        params: {
          template: 'string (required) — id шаблона из /templates (fry, db, doge, buzz…)',
          top:      'string (optional) — текст сверху',
          bottom:   'string (optional) — текст снизу',
        },
        example:   '/api/meme?template=fry&top=Not sure if&bottom=this is a meme',
        response:  'image/png — бинарное изображение PNG',
        payment: {
          scheme:  'exact',
          network: NETWORK,
          asset:   USDC_ASSET,
          amount:  `${PRICE_ATOMIC} atomic units (${PRICE_HUMAN} USDC)`,
          payTo:   PAY_TO_ADDRESS,
        },
        cache_ttl_sec: CACHE_TTL / 1000,
      },
    ],
    links: {
      health:    '/health',
      discovery: '/.well-known/x402',
      templates: '/api/templates',
    },
  });
});

// Список доступных шаблонов (бесплатный endpoint для дискавери)
app.get('/api/templates', async (_req, res) => {
  const templates = await getTemplates();
  if (!templates) {
    return res.status(503).json({
      error:   'TEMPLATES_UNAVAILABLE',
      message: 'Не удалось загрузить список шаблонов. Попробуй позже.',
      source:  MEMEGEN_BASE + '/templates/',
    });
  }

  // Возвращаем облегчённый список: только id, name, пример
  const list = templates.map(t => ({
    id:      t.id,
    name:    t.name,
    lines:   t.lines,
    example: t.example?.url || null,
    blank:   t.blank || null,
  }));

  res.json({
    count:     list.length,
    templates: list,
    source:    MEMEGEN_BASE + '/templates/',
  });
});

// ─── Основной платный endpoint ────────────────────────────────────────────────

app.get('/api/meme', async (req, res) => {
  const template = (req.query.template || '').trim();
  const top      = (req.query.top      || '').trim();
  const bottom   = (req.query.bottom   || '').trim();

  // Валидация обязательного параметра
  if (!template) {
    return res.status(400).json({
      error:   'BAD_REQUEST',
      message: 'Параметр template обязателен.',
      hint:    'Пример: /api/meme?template=fry&top=Not sure if&bottom=this works',
      templates_list: `${MEMEGEN_BASE}/templates/`,
    });
  }

  // Проверка длины текста (memegen лимит — 200 символов)
  if (top.length > 200 || bottom.length > 200) {
    return res.status(422).json({
      error:   'TEXT_TOO_LONG',
      message: 'Текст top и bottom не должен превышать 200 символов каждый.',
    });
  }

  const cacheKey = buildCacheKey(template, top, bottom);

  // Cache hit — отдаём из кэша
  const cached = getCached(cacheKey);
  if (cached) {
    res.set({
      'Content-Type':  cached.contentType,
      'X-Cache':       'HIT',
      'Cache-Control': 'public, max-age=3600',
      'X-Meme-Template': template,
    });
    return res.send(cached.buffer);
  }

  // Загружаем изображение с memegen.link
  try {
    const { buffer, contentType } = await fetchMemeImage(template, top, bottom);

    // Сохраняем в кэш
    setCache(cacheKey, buffer, contentType);

    // Отдаём изображение
    res.set({
      'Content-Type':   contentType,
      'Content-Length': buffer.length,
      'X-Cache':        'MISS',
      'Cache-Control':  'public, max-age=3600',
      'X-Meme-Template': template,
      'X-Meme-Source':  buildMemeUrl(template, top, bottom),
    });
    return res.send(buffer);

  } catch (err) {
    const status  = err.status  || 500;
    const code    = err.code    || 'INTERNAL_ERROR';
    const message = err.message || 'Внутренняя ошибка сервера';
    return res.status(status).json({ error: code, message });
  }
});

// 404 fallback
app.use((_req, res) => {
  res.status(404).json({
    error:   'NOT_FOUND',
    message: 'Маршрут не найден',
    routes:  [
      '/health',
      '/.well-known/x402',
      '/api/templates',
      '/api/meme?template=fry&top=text&bottom=text',
    ],
  });
});

// ─── Start + предзагрузка списка шаблонов ────────────────────────────────────

app.listen(PORT, async () => {
  console.log(`\n😂  meme-x402 запущен на порту ${PORT}`);
  console.log(`   Сеть:        ${NETWORK}`);
  console.log(`   Токен:       ${USDC_ASSET}`);
  console.log(`   Цена:        ${PRICE_HUMAN} USDC (${PRICE_ATOMIC} atomic units)`);
  console.log(`   Кошелёк:     ${PAY_TO_ADDRESS}`);
  console.log(`   Фасилитатор: ${FACILITATOR_URL}`);
  console.log(`   Кэш TTL:     ${CACHE_TTL / 1000 / 60} минут`);
  console.log(`\n   GET /health                              — статус`);
  console.log(`   GET /.well-known/x402                    — Discovery`);
  console.log(`   GET /api/templates                       — список шаблонов`);
  console.log(`   GET /api/meme?template=fry&top=...       — генерация мема\n`);

  // Предзагружаем список шаблонов в фоне
  console.log('   Загружаю список шаблонов memegen.link...');
  const templates = await getTemplates();
  if (templates) {
    console.log(`   ✓ Загружено ${templates.length} шаблонов (кэш 24 ч)\n`);
  } else {
    console.warn('   ⚠ Не удалось загрузить шаблоны (будут загружены при первом запросе)\n');
  }
});
