# Промпт задачи: MOSHCAM — live datamosh с камеры в браузере

## 1. Постановка задачи

Сделать собственный проект по мотивам **https://supermosh.github.io/live** — живой датамош с камеры прямо в браузере, с современным оформлением, удобным управлением с телефона и десктопа. Репозиторий: `https://github.com/eraseredraw/moshcam` (владелец `eraseredraw`, GitHub Pages).

Точные уточнения пользователя:
- «мне нужно тот же самый способ» — воспроизвести **механику датамоша оригинала**, а не визуальную имитацию на Canvas 2D.
- «и вообще из2чи все про датамош» — разобрать механизм до дна.
- «чтобы с телефона в браузере тоже это работало, а не только с компа» — мобильный браузер обязателен.
- «потом может приложение на телефон сделаем» — код должен быть пригоден как база для Telegram WebApp / Mini App.
- «убери упоминание того что это будет работать ткмто тамто, минимальное колво инфы о проекте. излишняя информативность вычурна» — никаких оговорок про совместимость браузеров и лишних пояснений в UI и документации.

## 2. Механика датамоша (эталон — Supermosh Live)

Источник: `https://github.com/supermosh/supermosh.github.io/blob/main/src/v3/Live.tsx` (строки 124–188), `src/v3/core.ts`, `src/scratch/live_webcodecs.ts`.

Датамош работает на **сжатых H.264-чанках** (`EncodedVideoChunk`), а не на пикселях:

1. `VideoEncoder` кодирует кадры с камеры в `avc1.42E01F` (Constrained Baseline), `codec, width, height` без битрейта/фрамрейта — параметры кодировщика берутся из `metadata.decoderConfig`.
2. `VideoDecoder` конфигурируется **только** из `metadata.decoderConfig` первого чанка (`decoder.configure(metadata.decoderConfig); needsKeyFrame = true;`). Пока не удалось получить конфиг — `delta`-чанки отбрасываются, на `key` бросается ошибка.
3. Каждый исходящий чанк проходит маршрутизацию:
   - `needsKeyFrame && chunk.type !== "key"` → пропустить; иначе `needsKeyFrame = false`.
   - **BREAK** (`isBreaking`): чанк не передаётся декодеру. Декодер сохраняет предыдущий референсный кадр, и следующий delta-чанк достраивает изображение поверх устаревшего кадра.
   - **GLIDE** (`isGliding && lastChunk`): вместо нового чанка декодеру повторно отдаётся `lastChunk` → движение замирает/плавно тянется.
   - `lastChunk = chunk`.
   - **STRETCH** (`isStretching`): тот же чанк декодируется `stretchFactor = 4` раза подряд → накопление ошибок предсказания, «плавление» изображения.
   - Обычный режим: `decoder.decode(chunk)`.
4. **CLEAN**: принудительный `keyFrame: true` в энкодере + `needsKeyFrame = true` → изображение мгновенно восстанавливается.
5. Отрисовка: декодированный `VideoFrame` рисуется в canvas; `timestamp: performance.now() * 1000`.

Суть: изображение портится **внутри H.264-декодера** из-за повторов и потерь delta-чанков, а не фильтрами поверх картинки.

## 3. Реализация в репозитории

### Общее ядро — `src/datamosh-core.js`
`createDatamoshCore({ configureDecoder, decode, getEffects, onEvent })` — точная маршрутизация из `Live.tsx`, общая для обоих движков: `configure`, `onChunk`, `clean`, `setStretchFactor`, `needsKeyFrame`. Дополнительно: аудиореактивность (громкость > 0.58 → break, > 0.2 → усиление stretch), авто-очистка, статистика эффектов.

### Движок 1 — `src/webcodecs-engine.js`
Прямой порт `Live.tsx`: `VideoEncoder`/`VideoDecoder`, `avc1.42E01F`, `metadata.decoderConfig`, `keyFrame: firstFrame || isKeyframing`, `VideoFrame(camCopyCanvas, { timestamp: performance.now() * 1000 })`, `encoder.encodeQueueSize`/`decoder.decodeQueueSize` как backpressure.

### Движок 2 — `src/wasm-h264-engine.js`
Тот же чанковый H.264-метод без WebCodecs, на WebAssembly:
- Энкодер: `src/vendor/h264.wasm` (minih264, CC0). Экспорты `memory, _initialize, open(w,h,gop), rows(), picture(channels), encode(key,frame_bytes,speed,qp_min,qp_max), data()`. Принимает PNG-подобные строки с filter byte `0` и RGBA (`picture(4)`), выдаёт Annex-B NAL: `[7,8,5]` на key, `[1]` на delta.
- Декодер: `src/vendor/broadway-mosh.wasm` (патченный Broadway h264bsd, BSD) — пропатчен синтез свежего `frame_num` на каждый декодируемый чанк в `h264bsd_slice_header.c` + согласование проверки границы единицы доступа в `h264bsd_storage.c`, `-O1 -fno-strict-aliasing -DDISABLE_OUTPUT_REORDERING`. Благодаря этому **повтор одного и того же delta-чанка выдаёт новый кадр с дрейфом**, как WebCodecs.
- Бинарники грузятся через `fetch(new URL("./vendor/*.wasm", import.meta.url))` — работает и на static-сервере, и в Vite build.
- Размеры кодирования кратны 16 (макроблоки H.264), короткая сторона 192/272/368 для 480/720/1080, максимум 640, `gop=1000`, буфер потока 2 MB. YUV→RGBA с mirrors в `putImageData`.
- Производительность (x86 Node, encode+decode): 320×180 ~90 fps, 480×270 ~81 fps, 640×360 ~49 fps.

### Выбор движка — `src/engine.js`
`WEBCODECS_SUPPORTED` → WebCodecs, иначе WASM. Оба движка реализуют один API `DatamoshEngine`: `start`, `setEffect`, `setStretchFactor`, `setAutoClean`, `setMirror`, `setAudioAnalyser`, `setAudioReactive`, `clean`, `stop`, `stream`, `mode`.

### UI — `index.html`, `styles.css`, `src/main.js`, `src/icons.js`, `src/recorder.js`
- Тёмная неоновая тема, адаптивная раскладка: видео на весь экран, нижний док с кнопками эффектов (удобно большим пальцем), выдвижная панель настроек, живой превью- ghost камеры поверх мosh-вывода, scanlines, HUD-статистика (fps, encoded, dropped, decoded, codec, эффект), аудиореактивность, запись WebM и PNG-снимок, Hotkeys `S/G/B/C/R/P/A/F`, лэтч эффектов для тачскрина, переключение камеры/зеркала, fullscreen.
- `src/recorder.js`: `MediaRecorder` с `canvas.captureStream(30)` + скачивание клипа/PNG.

## 4. Ограничения и дерево файлов

```
index.html              UI
styles.css              тема
src/datamosh-core.js    точная маршрутизация чанков
src/webcodecs-engine.js движок WebCodecs
src/wasm-h264-engine.js движок WASM H.264
src/vendor/h264.wasm    minih264 (CC0)
src/vendor/broadway-mosh.wasm  Broadway h264bsd (BSD, пропатчен)
src/vendor/LICENSE.broadway.txt
src/engine.js           выбор движка
src/main.js             состояние UI и ввод
src/recorder.js         запись + PNG
src/icons.js            inline SVG
package.json, vite.config.js, manifest.webmanifest, icon.svg
README.md, TASK_PROMPT.md
```

Никаких runtime-зависимостей; Vite опционален для dev/build. Камера требует HTTPS или localhost.

## 5. Проверка

- `node --check src/*.js` — синтаксис всех модулей.
- `npm run build` — сборка Vite (включая копирование `src/vendor/*.wasm`).
- `node /tmp/opencode/codecs/test-wasm2.js <wasm>` и `test-long.js` — повтор delta-чанков даёт новые кадры с дрейфом; 200+ кадров без рассинхрона.
- `node /tmp/opencode/codecs/bench.js` — fps энкод+декод.
- Живой URL: `https://eraseredraw.github.io/moshcam/`.

## 6. Атрибуция

Механика и идея: [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu). Энкодер `minih264` (CC0). Декодер `Broadway` (BSD 3-clause, лицензия в `src/vendor/LICENSE.broadway.txt`).
