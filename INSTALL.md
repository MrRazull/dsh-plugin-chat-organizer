# Установка dsh-plugin-chat-organizer (для человека)

Пошаговая установка плагина temp-чатов и приоритетной сортировки в
DeepSeek Harness. занимает ~5 минут. Если что-то падает — см. «Диагностика»
в README.md.

## Шаг 0. Проверьте окружение

- Установлен DSH и команда `dsh` доступна в терминале:

  ```text
  dsh -V
  ```

  Подходящие версии: `0.1.5-rc.1` или `0.1.5-rc.2`.

- Установлен Node.js 20+ и pnpm (`npm i -g pnpm@10`, если `pnpm --version`
  не отвечает).

## Шаг 1. Получите архив плагина

Скачайте `dsh-plugin-chat-organizer-<version>.tgz` из репозитория
(раздел Releases) — или соберите из исходников:

```text
git clone <repo-url> dsh-plugin-chat-organizer
cd dsh-plugin-chat-organizer
npm install --legacy-peer-deps
npm run build:client
npm pack
```

## Шаг 2. Скопируйте архив в хранилище пакетов DSH

```text
copy dsh-plugin-chat-organizer-<version>.tgz %USERPROFILE%\.dsh\packages\
```

Это важно: устанавливать по пути с пробелами или спецсимволами (`+`, `&`)
npm-установщик DSH не любит. `%USERPROFILE%\.dsh\packages` — проверенное место.

## Шаг 3. Установите плагин в профиль

Для рабочего профиля `web`:

```text
dsh plugin --profile web add -w "%USERPROFILE%\.dsh\packages\dsh-plugin-chat-organizer-<version>.tgz"
```

Флаг `-w` нужен, потому что профиль DSH — pnpm-workspace.

Перед установкой в рабочий профиль рекомендуется сделать резервную копию:

```text
copy %USERPROFILE%\.dsh\settings.yaml %USERPROFILE%\.dsh\settings.yaml.backup
copy %USERPROFILE%\.dsh\profiles\web\cordis.patch.yml %USERPROFILE%\.dsh\profiles\web\cordis.patch.yml.backup
```

Для безопасной проверки можно сначала поставить в отдельный профиль:

```text
dsh --profile chat-organizer-test --from-default-profile web
dsh plugin --profile chat-organizer-test add -w "%USERPROFILE%\.dsh\packages\dsh-plugin-chat-organizer-<version>.tgz"
dsh --profile chat-organizer-test --port 3099
```

## Шаг 4. Перезапустите DSH и reload браузера

Полностью закройте DSH (все процессы) и запустите заново. В браузере:
`Ctrl+F5` (очистка кэша страницы).

## Шаг 5. Проверьте установку

1. В сайдбаре внизу появилась кнопка **«+ Temp-чат»**.
2. Команда `/temp` в поле ввода создаёт temp-чат.
3. `Settings → Чаты` открывается и показывает настройки.
4. чекбокс «Сортировка "по приоритету"» переключает вид списка;
   правый клик по чату открывает меню приоритета.

## Шаг 6. Что настроить (по желанию)

`Settings → Чаты`:

- **Сортировка «по приоритету»** — тот же чекбокс, что в сайдбаре.
- **Предупреждать о рисках** — тост при создании temp-чата.
- **Корень temp-папок** — свой абсолютный путь без %-переменных вместо
  системного temp; кнопка «Сохранить корень» + превью фактического пути.

`cordis.patch.yml` профиля — базовые значения, если DSH не запускается
(см. `cordis.patch.yml` в архиве плагина с комментариями).

## Удаление

```text
dsh plugin --profile web remove -w dsh-plugin-chat-organizer
```

Затем перезапустите DSH. Данные плагина — только запись
`dsh-plugin-chat-organizer.state.v1` в localStorage браузера (приоритеты и
метки temp) плюс сами temp-папки в системном temp; можно удалить вручную.
