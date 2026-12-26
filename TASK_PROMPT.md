# Промпт задачи: MOSHCAM — живой датамош с камеры в браузере

## 1. Задача

Сделать собственный проект в духе https://supermosh.github.io/live — живой датамош с камеры в браузере, но с современным оформлением и удобным управлением с телефона. Репозиторий: `https://github.com/eraseredraw/moshcam` (владелец `eraseredraw`, GitHub Pages).

Уточнения пользователя:
- нужен **тот же способ** получения датамоша, что в оригинале: работа со сжатыми H.264-кадрами, а не визуальная имитация на Canvas 2D;
- разобрать механику датамоша до дна;
- обязательная работа с телефона в браузере;
- в перспективе — приложение для Telegram (база для WebApp / Mini App);
- минимум информации о проекте в UI и документации, никаких оговорок про совместимость браузеров, лишняя информативность вычурна.

## 2. Механика

Датамош возникает **внутри H.264-декодера**. Энкодер выдаёт сжатые кадры (ключевые `key` и разностные `delta`), а маршрутизатор решает, что именно передать декодеру:

- **Clean** — принудительный ключевой кадр сбрасывает состояние декодера, изображение восстанавливается.
- **Break** — очередной кадр не передаётся декодеру. Следующий delta-кадр достраивает картинку поверх устаревшего референса.
- **Glide** — вместо нового кадра декодеру повторно отдаётся предыдущий. Движение замирает и тянется.
- **Stretch** — один и тот же кадр декодируется несколько раз подряд (базовый коэффициент 4), ошибки предсказания накапливаются, движение «плавится».
- **Аудиореактивность** — громкость микрофона управляет теми же параметрами: пик → break, ниже порога → усиление повторов.

Ключевой момент: до получения конфигурации декодера `delta`-кадры отбрасываются, после сброса (`clean`) декодер ждёт ближайший `key`. Никаких пиксельных фильтров поверх картинки.

## 3. Архитектура

### `src/chunk-router.js`
Общий для обоих бэкендов конечный автомат `ChunkRouter`: `arm(config)`, `ingest(chunk, metadata)`, `resync()`, `setGain(n)`, флаги `awaitingKey` / `gain`. Решает судьбу каждого сжатого кадра и сообщает бэкенду о событии (`arm`, `tear`, `hold`, `amplify`, `emit`) для статистики.

### `src/media.js`
Общие помощники: `openCamera` (getUserMedia с мягким откатом на видео без аудио), `startVideoElement`, `fitCaptureSize` (чётные размеры для WebCodecs), `fitBlockSize` (кратные 16 для макроблоков H.264, короткая сторона 192/272/368, максимум 640), `makeSurface`, `AudioSensor` (RMS с сглаживанием).

### `src/webcodecs-engine.js`
Прямой конвейер `VideoEncoder` → `ChunkRouter` → `VideoDecoder`: профиль `avc1.42E01F`, конфиг энкодера `{ codec, width, height }`, декодер конфигурируется из `metadata.decoderConfig`, кадр камеры сначала рисуется в полотно для правильной ориентации на телефоне, `VideoFrame(..., { timestamp: performance.now() * 1000 })`, backpressure через `encodeQueueSize` / `decodeQueueSize`. Отрисовка декодированного кадра с зеркалом.

### `src/wasm-h264-engine.js` + `src/mosh-worker.js`
Тот же конвейер без WebCodecs, целиком в модульном Web Worker:
- Энкодер `src/vendor/h264.wasm` (`minih264`, CC0): `open(w,h,gop)`, `rows()`, `picture(4)` (RGBA со строками PNG, filter byte `0`), `encode(key, frame_bytes, speed, qp_min, qp_max)`, `data()`. На ключевом кадре отдаёт SPS/PPS/IDR, на остальных — delta.
- Декодер `src/vendor/broadway-mosh.wasm` (`Broadway` h264bsd, BSD): в `h264bsd_slice_header.c` синтезируется свежий `frame_num` на каждый декодируемый чанк, в `h264bsd_storage.c` согласована проверка границы единицы доступа; сборка с `-O1 -fno-strict-aliasing -DDISABLE_OUTPUT_REORDERING`. Благодаря этому повтор одного и того же delta-чанка выдаёт новый кадр с дрейфом, а не отбрасывается декодером.
- Буфер потока 2 MB, `gop = 1000`, `frameBytes ≈ 0.08 · w · h`.
- Воркер получает RGBA-буфер камеры по transfer, кодирует, прогоняет через `ChunkRouter`, декодирует, переводит YUV→RGBA (с зеркалом) и возвращает готовый RGBA-буфер по transfer. Буферы пере循环利用 по схеме ping-pong через сообщение `recycle`.
- Главный поток делает только `drawImage` камеры, `getImageData`, `putImageData` и не блокируется кодеком.
- Воркер общается короткими сообщениями: `boot` / `ready`, `frame` / `frame|tick`, `resync`, `recycle`, `dispose`. Сигнал `awaitingKey` позволяет главному потоку вовремя выставлять ключевой кадр после `clean`.

### `src/engine.js`
`createMoshEngine(options, preferred)` выбирает WebCodecs, иначе WASM. Если WebCodecs не поддерживает конфиг, `main.js` тихо пересоздаёт движок с `"wasm"`.

### Интерфейс
`index.html`, `styles.css`, `src/main.js`, `src/icons.js`, `src/recorder.js`: тёмная неоновая тема, полноэкранный вывод, нижний док с эффектами под палец, выдвижная панель настроек, превью-призрак камеры, scanlines, HUD (fps, кадры, дропы, кодек, разрешение), аудиореактивность, запись клипа (`MP4`/`WebM`) и PNG-снимок, hotkeys `S/G/B/C/R/P/A/F`, лэтч эффектов для тачскрина, смена камеры, зеркало, fullscreen.

## 4. Дерево проекта

```
index.html, styles.css   интерфейс
manifest.webmanifest, icon.svg
src/main.js              состояние UI и ввод
src/engine.js            выбор бэкенда
src/media.js             камера, геометрия, аудио
src/chunk-router.js      маршрутизация сжатых кадров
src/webcodecs-engine.js  бэкенд WebCodecs
src/wasm-h264-engine.js  бэкенд WASM (главный поток)
src/mosh-worker.js       воркер с кодеками
src/vendor/h264.wasm     minih264 (CC0)
src/vendor/broadway-mosh.wasm  Broadway (BSD, патч под повторы)
src/vendor/LICENSE.broadway.txt
src/recorder.js          запись + PNG
src/icons.js             inline SVG
package.json, vite.config.js
README.md, TASK_PROMPT.md
```

Без runtime-зависимостей; Vite опционален для dev/build. Камера требует HTTPS или localhost.

## 5. Проверка

- `node --check src/*.js` — синтаксис.
- `npm run build` — сборка Vite, оба `.wasm` попадают в `dist/assets`.
- Тест повторов: последовательность обычных кадров → многократный повтор одного delta-чанка → новые кадры с дрейфом → продолжение обычного потока.
- Тест маршрутизатора: key → delta → stretch ×4 → glide → break → clean → key.
- Бенч энкод+декод: 320×180 ~90 fps, 480×270 ~81 fps, 640×360 ~49 fps (x86 Node).
- Живой URL: `https://eraseredraw.github.io/moshcam/`.

## 6. Атрибуция

Идея механики: [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu).
Энкодер `minih264` (CC0). Декодер `Broadway` (BSD 3-clause, лицензия в `src/vendor/LICENSE.broadway.txt`).
