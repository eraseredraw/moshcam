# MOSHCAM

Живой датамош с камеры прямо в браузере.

## Запуск

```bash
python3 -m http.server 8080
# http://localhost:8080
```

Или `npm install && npm run dev -- --host`.

## Управление

| Клавиша | Действие |
| --- | --- |
| `S` | Stretch — удерживать |
| `G` | Glide — удерживать |
| `B` | Break — удерживать |
| `C` | Clean — восстановить кадр |
| `R` | Запись |
| `P` | PNG-снимок |
| `A` | Аудиореактивность |
| `F` | Полный экран |

На телефоне — те же кнопки в нижнем доке, удержание или режим лэтча в настройках.

## Устройство

Поток с камеры кодируется в H.264, а сжатые кадры до декодера доходят не в исходном порядке: часть отбрасывается, часть повторяется, часть декодируется несколько раз. Картинка ломается внутри декодера, за счёт сдвига референсных кадров, а не наложением фильтров.

Два бэкенда с общей логикой: WebCodecs и WASM (`minih264` + пропатченный `Broadway`). В WASM-режиме кодирование, декодирование и перевод YUV→RGBA вынесены в Web Worker, на главном потоке остаётся только захват камеры и отрисовка.

## Файлы

```
index.html, styles.css   интерфейс
src/main.js              состояние и ввод
src/engine.js            выбор бэкенда
src/media.js             камера, размеры, аудио
src/chunk-router.js      маршрутизация сжатых кадров
src/webcodecs-engine.js  бэкенд WebCodecs
src/wasm-h264-engine.js  бэкенд WASM
src/mosh-worker.js       воркер с кодеками
src/vendor/*.wasm        H.264-кодек
src/recorder.js          запись клипа и снимок
src/icons.js             SVG-иконки
TASK_PROMPT.md           описание задачи
```

## Благодарности

Идея механики: [Supermosh](https://github.com/supermosh/supermosh.github.io) (GPL-3.0, Nino Filiu).
Кодеки: `minih264` (CC0), `Broadway` (BSD, `src/vendor/LICENSE.broadway.txt`).
