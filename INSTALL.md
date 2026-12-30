# Установка Chat Organizer

Для примеров ниже нужен профиль `web`. Если вы используете другой профиль, замените его имя в командах. Команды для Windows рассчитаны на командную строку **cmd.exe**.

## Шаг 0. Проверьте окружение

- Установлен DSH и команда `dsh` доступна в терминале:

  ```text
  dsh -V
  ```

  Подходящие версии: `0.1.5-rc.1` или `0.1.5-rc.2`.

- Установлен Node.js 20+ и pnpm (`npm i -g pnpm@10`, если `pnpm --version`
  не отвечает).

## Шаг 1. Получите архив плагина

[Скачайте dsh-plugin-chat-organizer-0.2.7.tgz](https://github.com/MrRazull/dsh-plugin-chat-organizer/releases/download/v0.2.7/dsh-plugin-chat-organizer-0.2.7.tgz) и откройте командную строку в папке с архивом. Если пакет уже скачан, переходите к шагу 2. Для сборки этой же версии из исходников выполните следующие команды.

```text
git clone --branch v0.2.7 --depth 1 https://github.com/MrRazull/dsh-plugin-chat-organizer.git
cd dsh-plugin-chat-organizer
npm ci --legacy-peer-deps
npm run build:client
npm pack
```

## Шаг 2. Скопируйте архив в хранилище пакетов DSH

```text
if not exist "%USERPROFILE%\.dsh\packages" mkdir "%USERPROFILE%\.dsh\packages"
copy "dsh-plugin-chat-organizer-0.2.7.tgz" "%USERPROFILE%\.dsh\packages\"
```

Это важно: устанавливать по пути с пробелами или спецсимволами (`+`, `&`)
npm-установщик DSH не любит. `%USERPROFILE%\.dsh\packages` — проверенное место.

## Шаг 3. Установите плагин в профиль

Если файлы настроек уже есть, сначала сделайте резервную копию.

```text
copy %USERPROFILE%\.dsh\settings.yaml %USERPROFILE%\.dsh\settings.yaml.backup
copy %USERPROFILE%\.dsh\profiles\web\cordis.patch.yml %USERPROFILE%\.dsh\profiles\web\cordis.patch.yml.backup
```

Для рабочего профиля `web`:

```text
dsh plugin --profile web add -w "%USERPROFILE%\.dsh\packages\dsh-plugin-chat-organizer-0.2.7.tgz"
```

Флаг `-w` нужен, потому что профиль DSH — pnpm-workspace.

Для безопасной проверки можно сначала поставить в отдельный профиль:

```text
dsh --profile chat-organizer-test --from-default-profile web
dsh plugin --profile chat-organizer-test add -w "%USERPROFILE%\.dsh\packages\dsh-plugin-chat-organizer-0.2.7.tgz"
dsh --profile chat-organizer-test --port 3099
```

## Шаг 4. Подготовьте совместимость temp composer

Этот шаг нужен **только** для `@deepseek-ai/dsh-client-ui-conversation@0.1.5-rc.2`. Для другой версии перейдите к шагу 5. В архиве релиза скрипт
находится в `package/scripts/compat.mjs`: распакуйте архив, перейдите в каталог
`package`, полностью закройте DSH, затем выполните:

```text
node scripts/compat.mjs apply
node scripts/compat.mjs check
```

Скрипт меняет только проверенный фрагмент `lib/client.js` host-пакета и создаёт
рядом `.chat-organizer-0.2.7.bak`. Он не регистрирует workspace и не трогает
реестр или данные DSH. Для другого UI-пакета или bundle скрипт завершится без
изменений — не продолжайте с ручной заменой кода. Откат: при закрытом DSH
выполните `node scripts/compat.mjs restore`, затем перезапустите DSH.

## Шаг 5. Перезапустите DSH и обновите страницу

Полностью закройте DSH (все процессы) и запустите заново. В браузере:
`Ctrl+F5` (очистка кэша страницы).

## Шаг 6. Проверьте установку

1. В сайдбаре внизу появилась кнопка **«+ Temp-чат»**.
2. Команда `/temp` в поле ввода создаёт temp-чат.
3. `Settings → Чаты` открывается и показывает настройки.
4. Чекбокс «Сортировка "по приоритету"» в футере сайдбара переключает вид списка;
   строки — обычные кнопки в списках: Tab переводит по ним фокус, Enter/Space
   открывают чат, правый клик или Shift+F10 открывают меню приоритета и действий.
   При первой загрузке списка вместо
   ложного пустого состояния показывается ожидание.

## Шаг 7. Что настроить (по желанию)

`Settings → Чаты`:

- **Сортировка «по приоритету»** — тот же чекбокс, что в сайдбаре.
- **Предупреждать о рисках** — настройка сохраняется сразу в Settings сервера.
- **Корень temp-папок** — свой абсолютный путь без %-переменных вместо
  системного temp; кнопка «Сохранить корень» + превью фактического пути.
  Если серверный корень успел измениться во время редактирования, форма
  показывает конфликт и сохраняет черновик; изменение только предупреждения
  о рисках не конфликтует с корнем.
- В узком rail чекбокс сортировки остаётся доступен, а список показывает
  компактные иконки чатов и фильтр со сбросом; клик по иконке раскрывает
  сайдбар и чат. Форки доступны рядом с исходными чатами, ошибки показаны
  в браузере и объявляются скринридером.
- Пока сервер не подтвердил первую загрузку списка, браузер показывает
  ожидание и предлагает обновить страницу, если список не появится.
- `tempRoot` должен быть абсолютным путём для ОС сервера (Windows на Windows,
  POSIX на Linux/macOS); `%TEMP%` и относительные пути дают системный temp.
  После загрузки server snapshot temp-чаты распознаются по точному
  `resolvedTempRoot`. Пока root ещё не загружен, запасная проверка ищет папку
  `dsh-temp-chats` с учётом регистра и разделителей конкретной ОС.

`cordis.patch.yml` профиля — базовые значения, если DSH не запускается
(см. `cordis.patch.yml` в архиве плагина с комментариями).

## Удаление

```text
dsh plugin --profile web remove -w dsh-plugin-chat-organizer
```

Затем перезапустите DSH. Приоритеты и метки temp находятся в записи
`dsh-plugin-chat-organizer.state.v1` в localStorage браузера. Настройки
предупреждения и корня хранятся в серверной секции Settings; сами temp-папки
остаются в системном temp или выбранном корне и удаляются отдельно.
