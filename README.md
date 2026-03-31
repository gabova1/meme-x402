# meme-x402

Микросервис, продающий **PNG-мемы по запросу** ботам и агентам за USDC-микроплатежи по протоколу [x402](https://x402.org).

| Параметр       | Значение                                          |
|----------------|---------------------------------------------------|
| Цена запроса   | **0.001 USDC** (1000 atomic units)                |
| Кэш TTL        | **1 час** (мемы не меняются — долгий кэш уместен) |
| Категория      | **Media**                                         |
| Ответ          | `image/png` — бинарное изображение                |
| Источник данных| [memegen.link](https://memegen.link) (бесплатно, без ключа) |
| Сеть           | Base Mainnet (`eip155:8453`)                      |

---

## Как это работает

```
Bot → GET /api/meme?template=fry&top=Not sure if&bottom=this works
          ↓ (без заголовка оплаты)
       ← 402 Payment Required + требования платежа

Bot подписывает EIP-3009 transfer (0.001 USDC) и повторяет запрос
          ↓
Middleware → фасилитатор (верификация) → on-chain settlement
          ↓
Сервер загружает PNG с memegen.link (или отдаёт из кэша)
          ↓
       ← 200 image/png  🖼
```

---

## Требования

- Node.js ≥ 18
- EVM-кошелёк для получения USDC (**рекомендуется Bybit Web3 Wallet**, сеть Base)
- API-ключ **не нужен** — memegen.link бесплатен

---

## Установка

```bash
git clone <your-repo-url>
cd meme-x402
npm install
```

---

## Настройка `.env`

```bash
cp .env.example .env
```

Минимальная конфигурация (только кошелёк):

```env
PAY_TO_ADDRESS=0xТвойBybitWeb3Адрес
```

Полная конфигурация:

```env
PAY_TO_ADDRESS=0xТвойBybitWeb3Адрес
PORT=3000
FACILITATOR_URL=https://x402.org/facilitator
NETWORK=eip155:8453
```

> **Тест без реальных денег:** установи `NETWORK=eip155:84532` и получи тестовый USDC → [faucet.circle.com](https://faucet.circle.com)

---

## Локальный запуск

```bash
# Разработка (авто-перезапуск)
npm run dev

# Продакшн
npm start
```

Вывод при старте:

```
😂  meme-x402 запущен на порту 3000
   Цена:    0.001 USDC (1000 atomic units)
   Кэш TTL: 60 минут

   Загружаю список шаблонов memegen.link...
   ✓ Загружено 215 шаблонов (кэш 24 ч)
```

---

## Эндпоинты

### `GET /health` — без оплаты

```bash
curl http://localhost:3000/health
```
```json
{
  "status": "ok",
  "service": "meme-x402",
  "network": "eip155:8453",
  "cache": { "memes": 12, "ttl_sec": 3600 }
}
```

---

### `GET /api/templates` — без оплаты

Список всех доступных шаблонов (200+ штук, кэшируется на 24 ч).

```bash
curl http://localhost:3000/api/templates
```
```json
{
  "count": 215,
  "templates": [
    { "id": "fry",   "name": "Futurama Fry",       "lines": 2 },
    { "id": "doge",  "name": "Doge",                "lines": 5 },
    { "id": "db",    "name": "Distracted Boyfriend", "lines": 3 },
    { "id": "buzz",  "name": "Buzz Lightyear",       "lines": 2 },
    { "id": "drake", "name": "Drake Hotline Bling",  "lines": 2 }
  ]
}
```

---

### `GET /.well-known/x402` — без оплаты

```bash
curl http://localhost:3000/.well-known/x402
```
```json
{
  "version": "1",
  "service": "Meme Generator API",
  "description": "Generate memes from templates",
  "category": "Media",
  "endpoints": [
    {
      "path": "/api/meme",
      "payment": { "amount": "1000 atomic units (0.001 USDC)" }
    }
  ]
}
```

---

### `GET /api/meme` — **требует оплату 0.001 USDC**

| Параметр   | Обязательный | Описание                                        |
|------------|:------------:|-------------------------------------------------|
| `template` | ✅            | ID шаблона из `/api/templates` (напр., `fry`)   |
| `top`      | ❌            | Текст сверху (пробелы разрешены)                |
| `bottom`   | ❌            | Текст снизу (пробелы разрешены)                 |

**Примеры запросов:**

```bash
# Без оплаты → 402
curl http://localhost:3000/api/meme?template=fry&top=Not sure if&bottom=this works

# Сохранить PNG в файл (с оплатой через x402-клиент)
curl -H "X-PAYMENT: <signed>" \
     "http://localhost:3000/api/meme?template=fry&top=Not sure if&bottom=this is x402" \
     --output meme.png

# Открыть в браузере напрямую
open "http://localhost:3000/api/meme?template=doge&top=wow&bottom=such payment"
```

**Ответ (200):**
- `Content-Type: image/png`
- `X-Cache: HIT` или `MISS`
- `X-Meme-Template: fry`
- Тело: бинарные данные PNG-изображения

**Популярные шаблоны:**

| ID       | Название              | Строк |
|----------|-----------------------|-------|
| `fry`    | Futurama Fry          | 2     |
| `doge`   | Doge                  | 5     |
| `db`     | Distracted Boyfriend  | 3     |
| `drake`  | Drake Hotline Bling   | 2     |
| `buzz`   | Buzz Lightyear        | 2     |
| `ackbar` | It's a Trap           | 2     |
| `aag`    | Ancient Aliens Guy    | 2     |
| `bender` | Bender                | 2     |
| `oprah`  | Oprah You Get         | 2     |
| `wonka`  | Condescending Wonka   | 2     |

---

## Кодирование текста

Сервер автоматически кодирует текст в формат memegen.link. Ты просто передаёшь обычный текст:

| Что передаёшь       | Что отправляется в memegen |
|---------------------|---------------------------|
| `Not sure if`       | `Not_sure_if`             |
| `it's a trap`       | `it's_a_trap`             |
| `100% sure`         | `100~p_sure`              |
| `why? because`      | `why~q_because`           |
| `a/b testing`       | `a~s b_testing`           |
| `#1 meme`           | `~h1_meme`                |

---

## Деплой на Render.com

### 1. Создай репозиторий

```bash
git init
git add server.js package.json .env.example .gitignore README.md
git commit -m "feat: meme-x402 — meme generator API via x402 micropayments"
git remote add origin https://github.com/<username>/meme-x402.git
git push -u origin main
```

### 2. Создай Web Service на Render

1. [render.com](https://render.com) → **New → Web Service** → подключи репозиторий.
2. Настройки:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. **Environment Variables:**

   | Key              | Value                          | Обязательно |
   |------------------|--------------------------------|-------------|
   | `PAY_TO_ADDRESS` | `0xТвойBybitWeb3Адрес`          | ✅           |
   | `FACILITATOR_URL`| `https://x402.org/facilitator` | ❌           |
   | `NETWORK`        | `eip155:8453`                  | ❌           |

   > `PORT` **не добавляй** — Render устанавливает его сам.

4. **Deploy** → дождись `Live`.

Сервис доступен по адресу: `https://meme-x402.onrender.com`

### 3. Тест после деплоя

```bash
# Проверка статуса
curl https://meme-x402.onrender.com/health

# Список шаблонов
curl https://meme-x402.onrender.com/api/templates | jq '.count'

# Открой в браузере (без оплаты → увидишь 402)
curl -i "https://meme-x402.onrender.com/api/meme?template=fry&top=just deployed&bottom=to Render"
```

---

## Регистрация в ScoutGate

### Шаг 1. Проверь метаданные

```bash
curl https://meme-x402.onrender.com/.well-known/x402
```

### Шаг 2. Зарегистрируй сервис (цена 0.001 USDC, категория Media)

```bash
curl -X POST https://api.scoutgate.io/v1/services/register \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://meme-x402.onrender.com",
    "metadataUrl": "https://meme-x402.onrender.com/.well-known/x402",
    "name": "Meme Generator API",
    "description": "Generate memes from templates",
    "category": "Media",
    "tags": ["memes", "images", "media", "generator", "png"],
    "price": {
      "amount": "1000",
      "currency": "USDC",
      "network": "eip155:8453",
      "human_readable": "0.001 USDC"
    }
  }'
```

### Шаг 3. Обновление записи

```bash
curl -X PATCH https://api.scoutgate.io/v1/services/<your-service-id> \
  -H "Authorization: Bearer <your-token>" \
  -H "Content-Type: application/json" \
  -d '{ "category": "Media", "price": { "amount": "1000" } }'
```

---

## Сравнение всех сервисов экосистемы

| Параметр       | weather-x402 | crypto-x402   | token-unlocks-x402  | **meme-x402**   |
|----------------|--------------|---------------|---------------------|-----------------|
| Данные         | Погода       | Курсы крипты  | Разблокировки       | **Мемы (PNG)**  |
| Источник       | OWM          | CoinGecko     | DropsTab/DefiLlama  | **memegen.link**|
| API-ключ       | Нужен        | Не нужен      | Опционально         | **Не нужен**    |
| Цена запроса   | 0.001 USDC   | 0.005 USDC    | 0.01 USDC           | **0.001 USDC**  |
| Кэш TTL        | 30 мин       | 30 сек        | 5 мин               | **60 мин**      |
| Тип ответа     | JSON         | JSON          | JSON                | **image/png**   |
| Категория      | —            | DeFi          | DeFi                | **Media**       |

---

## Структура проекта

```
meme-x402/
├── server.js        # Основной сервер (ES modules)
├── package.json     # Зависимости и скрипты
├── .env.example     # Шаблон переменных окружения
├── .gitignore       # Исключает node_modules и .env
└── README.md        # Документация
```
