# DayFlow Android

Папка для подготовки Android-разработки в Windows. В [openapi.yaml](openapi.yaml) лежит проверенный снимок текущего контракта backend. Перед интеграцией сравни его со схемой тестового сервера.

## Подготовка Windows

1. Скопируй папку на диск Windows, например в `C:\dev\dayflow-android-handoff`.
2. Установи Node.js LTS и Android Studio. В SDK Manager установи Android SDK, Platform-Tools и Android Emulator. Через Device Manager создай виртуальное устройство или подключи телефон с включённой USB-отладкой.
3. Проверь из PowerShell, что инструменты доступны.

```powershell
node --version
npm --version
adb devices
```

[Настройка Android Studio и SDK для Expo](https://docs.expo.dev/workflow/android-studio-emulator/).

## Подключение к DayFlow API

- Из Windows проверь запущенный в WSL backend командой `curl.exe --fail http://localhost:8000/readyz`. Для этого примера backend должен слушать порт 8000, доступный из Windows.
- Для отладки через Android Emulator или телефон, подключённый через ADB, можно выполнить в PowerShell `adb reverse tcp:8000 tcp:8000` и использовать в debug-сборке `http://127.0.0.1:8000` как адрес API. Для финальной проверки на телефоне используй доступный ему HTTPS-адрес.
- Схема актуального сервера доступна по `/api/v1/schema`. В приложение передаётся только адрес API. Ключи LLM и STT задаются на backend.

Expo получает origin API без суффикса `/api/v1` из `EXPO_PUBLIC_DAYFLOW_API_URL`. Для локальной debug-сборки установи переменную перед запуском Metro. Для релизной сборки нужен HTTPS. Токен обновления хранится в Android Keystore через Expo SecureStore.

```powershell
adb reverse tcp:8000 tcp:8000
$env:EXPO_PUBLIC_DAYFLOW_API_URL = 'http://127.0.0.1:8000'
```

[Подключение Android к локальному серверу](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server).

## После разрешения Stage 2

Распакуй архив целиком в будущий корень репозитория, например `C:\dev\dayflow-android`. Запускай Codex или Gemini CLI именно из этой папки. При создании проекта агент перенесёт файлы Expo-шаблона из временного каталога в этот же корень, сохранив инструкции и настройки.

Передай агенту команду:

> Прочитай AGENTS.md и проверь M00. Если переход в Stage 2 разрешён, выполняй открытые задачи по ANDROID_PLAN.md в порядке зависимостей. Проверяй результат, открывай PR и обновляй таблицу ниже. Если задача заблокирована, укажи причину и продолжай независимые задачи.

## Трекер

Статусы: ожидает, доступна, в работе, на ревью, готова, заблокирована. В последней колонке записывай ветку/PR, фактического агента и модель, команды и результаты, для проверки на телефоне — устройство и версию Android.

| ID | Задача | Статус | Результат / блокер |
|---|---|---|---|
| M00 | Допуск к Stage 2 | готова | Владелец принял готовность локального backend и разрешил начать Android-разработку. [Свидетельства M00](#проверка-m00) |
| M01 | Expo, TypeScript и CI | готова | Ветка `feat/m01-expo-bootstrap`. Каркас приложения на Expo SDK 58. Основной агент настроил проект, `routine_development` (`gpt-6-luna`, high) подготовил CI и тест стартового маршрута. Слито в `master` на `07e4d0c`. Локально прошли lint, TypeScript, тест стартового маршрута (1 из 1) и экспорт Android-бандла. Чистая установка и проверки прошли на Windows и в CI. Debug APK собран и запущен на эмуляторе Android 17 (API 37). [Проверка M01](#проверка-m01). [PR Android #2](https://github.com/balconyRewrap/dayflow-frontend/pull/2) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/46934243206) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/46936404498) · [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/2#pullrequestreview-6170433002) |
| M02 | API, аккаунт и сессия | готова | Ветка `feat/m02-auth-session`. API и сессию реализовал `complex_development` (`gpt-6.2-sol`, high по конфигурации роли). Локально прошли ESLint, TypeScript и 19 из 19 тестов Jest на Node.js 24. Проверки JWT на стенде и сессии на эмуляторе Android 17 прошли. Слито в `master` на `1ae2db7`. [PR Android #3](https://github.com/balconyRewrap/dayflow-frontend/pull/3) · [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/3#pullrequestreview-6170916191) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47119271307) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47119264190) |
| M03 | Задачи и ввод параметров дня | на ревью | Ветка `feat/m03-study-inputs`. Часть реализации подготовил `routine_development` (`gpt-6-luna`, high), затем из-за лимита модели работу завершил `complex_development` (`gpt-6.2-sol`, high по конфигурации роли). ESLint, TypeScript и 34 теста Jest прошли. Повторное ревью прошло, проверка на эмуляторе продолжается. [PR Android #4](https://github.com/balconyRewrap/dayflow-frontend/pull/4) |
| M04 | Сегодня, утренний обзор и риски | ожидает | Зависит от M03. |
| M05 | Предпросмотр, альтернативы и подтверждение | ожидает | Зависит от M04. |
| M06 | Ассистент и запись речи | ожидает | Зависит от M05. |
| M07 | Выполнение и перепланирование | ожидает | Зависит от M05. |
| M08 | Локальные уведомления Android | ожидает | Зависит от M07. |
| M09 | APK и сквозная приёмка | ожидает | Зависит от M06 и M08. Для приёмки нужны доступный телефону HTTPS-стенд и физический Android. При проверке `adb devices -l` список устройств был пуст. |

### Проверка M00

- 2026-12-02 владелец явно разрешил начать Stage 2 и подтвердил готовность backend: «бекэнд проверен, ты можешь начинать. Прямо сейчас по нему можно стучать по http://127.0.0.1:8000». Репозиторий Android — `balconyRewrap/dayflow-frontend`, основная ветка `master`. Проверку выполнил основной агент Codex. В конфигурации выбран `gpt-6.2-sol` с уровнем рассуждения `medium`, фактический вариант модели в CLI не подтверждён. Ветка трекера `docs/m00-stage-2-readiness`. [PR Android #1](https://github.com/balconyRewrap/dayflow-frontend/pull/1).
- Автоматическая проверка backend. PR проверки Stage 1 слит в `master` на `a1a4213`. В отчёте зафиксированы 43 пройденных теста с PostgreSQL, Ruff, проверки Django, миграций и строгая валидация OpenAPI. CI для push и PR прошёл. [PR backend #2](https://github.com/balconyRewrap/dayflow-backend/pull/2) · [CI PR](https://github.com/balconyRewrap/dayflow-backend/actions/runs/46923103613) · [CI push](https://github.com/balconyRewrap/dayflow-backend/actions/runs/46921197370)
- Стендовая проверка из Windows. `http://127.0.0.1:8000/readyz` вернул HTTP 200 и `{"status": "ready"}`. `GET /api/v1/schema` вернул HTTP 200. Схема OpenAPI 3.0.3, API 1.0.0, совпала с `openapi.yaml` после нормализации переводов строк. Сравнение охватило 43 операции, расхождений нет. Команды для повторной проверки приведены ниже.
- Открытые проверки в трекере backend. B03 — GitHub API вернул `protected: false` для `master`. B19 — в отчёте подтверждены TLS, перезапуск и восстановление на локальном стенде. Публичный HTTPS будет проверен для M09. B20 — в материалах передачи описана локальная проверка реальных LLM и STT, в слитом отчёте приведено демо с отключёнными провайдерами. Реальные STT и LLM входят в приёмку M06 и M09. [Трекер backend на `a1a4213`](https://github.com/balconyRewrap/dayflow-backend/blob/a1a42138ea34541852ccc02e37b413f3392ea776/README.md#backend-task-tracker)

```powershell
$baseUrl = 'http://127.0.0.1:8000'
$readiness = curl.exe --noproxy '*' --fail --silent --show-error --max-time 10 "$baseUrl/readyz"
if ($LASTEXITCODE -ne 0 -or ($readiness | ConvertFrom-Json).status -ne 'ready') {
    throw 'Backend readiness check failed'
}
$schema = curl.exe --noproxy '*' --fail --silent --show-error --max-time 10 "$baseUrl/api/v1/schema"
if ($LASTEXITCODE -ne 0) {
    throw 'Could not download the OpenAPI schema'
}
$snapshot = Get-Content -Encoding UTF8 openapi.yaml
if (($schema -join "`n") -cne ($snapshot -join "`n")) {
    throw 'The server schema differs from openapi.yaml'
}
'Ready; OpenAPI matches the repository snapshot'
```

### Запуск Android-приложения

Для локальной сборки нужны Node.js 24 LTS, JDK 17, Android SDK 37 и запущенный эмулятор или подключённое устройство. Укажи каталог SDK в `ANDROID_HOME` и добавь его `platform-tools` в `PATH`. Для сборки на Windows используй короткий путь без пробелов, например `D:\df`. [Сборка Reanimated на Windows](https://docs.swmansion.com/react-native-reanimated/docs/guides/building-on-windows/)

```powershell
npm ci
npm run android
```

После установки debug-сборки `npm start` запускает Metro для следующего сеанса разработки. GitHub Actions запускает те же проверки, что доступны локально.

```powershell
npm run lint
npm run typecheck
npm test -- --ci --runInBand
```

### Проверка M01

- Автоматические проверки. На Windows с Node.js 24.23.0 прошли `npm ci`, `npm run lint`, `npm run typecheck`, `npm test -- --ci --runInBand` (1 из 1). Android-бандл проверен командой `npx expo export --platform android`. Linux runner повторил чистую установку, lint, TypeScript и Jest. [CI](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/46932068306)
- Нативная проверка из свежего checkout коммита `231b357` в `D:\df`. `npm ci` и `npm run android -- --no-install --no-bundler --device emulator-5554` собрали и установили `android/app/build/outputs/apk/debug/app-debug.apk`. На `DayFlow_API_37` (`sdk_gphone64_x86_64`, Android 17, API 37) инструмент `adb shell uiautomator dump` подтвердил заголовок `DayFlow` в `com.dayflow.android`. Для этого запуска Metro слушал `localhost:8081`, а приложение получило разрешение на локальную сеть и подключилось через `10.0.2.2:8081`.
- Диагностика. `complex_development` (`gpt-6.2-sol`, high по конфигурации роли) подтвердил, что Ninja 1.10.2 не создавал каталог Reanimated с путём в 260 символов. Сборка из короткого пути прошла. `critical_review` (`gpt-6.2-astra`) выявил, что Android 17 блокировал доступ debug-приложения к Metro до выдачи `ACCESS_LOCAL_NETWORK`.

### Стендовая проверка M02

- 2026-12-03 локальный backend восстановлен через существующий PostgreSQL-контейнер и Django. Запросы к `/readyz` из Windows и с Android 17 через `adb reverse` вернули HTTP 200. Схема `/api/v1/schema` снова совпала с `openapi.yaml`.
- API-проверка с двумя временными аккаунтами подтвердила регистрацию (201), вход и два разных ответа `/me`, ротацию refresh (200), отказ старому refresh (401) и отзыв refresh при выходе (204, после выхода refresh вернул 401). Оба аккаунта удалены после проверки.
- Расхождение в API 1.0.0, `DELETE /api/v1/me` (`me_destroy`). Снимок и схема стенда опускают `requestBody`. Реализация требует JSON с `confirm: true` и текущим `password`. Без тела стенд возвращает 400, с подтверждённым паролем — 204. Расхождение касается удаления аккаунта из настроек. Согласование изменения схемы нужно провести отдельным PR в backend перед этой интеграцией. [Код операции backend](https://github.com/balconyRewrap/dayflow-backend/blob/a1a42138ea34541852ccc02e37b413f3392ea776/backend/accounts/api.py#L152)
- Ревью изоляции (critical_review, `gpt-6.2-astra`) выявило два риска. Добавлены запрет перенаправлений в Android-транспорте и устойчивый признак незавершённого выхода. Регрессии проверяют оба случая, включая новый запуск с ошибкой удаления токена.
- Эмулятор `DayFlow_API_37` (`sdk_gphone64_x86_64`, Android 17, API 37). Debug APK с встроенным JS-бандлом `d68a427` и `EXPO_PUBLIC_DAYFLOW_API_URL=http://127.0.0.1:8000` прошёл регистрацию, вход, восстановление после перезапуска процесса, запуск при отключённом `adb reverse`, повтор после восстановления связи, выход с перезапуском и вход второго аккаунта. 19 автоматических тестов покрывают также отказ истёкшему refresh и сбои при очистке.

### Стендовая проверка M03

- API 1.0.0. Проверены создание и редактирование задачи, пагинация и действия `complete`, `reopen`, `archive`. Исходная оценка сохраняется, запрос задачи второго аккаунта возвращает 404.
- На двух датах проверены свободные окна, вычитание занятых окон и разные бюджеты сложной работы. `confirmed` различает отсутствующий и подтверждённый пустой день.
- Уточнение контракта API 1.0.0 для `PUT /api/v1/availability/{date}` (`availability_update`). В схеме `Window.start` и `Window.end` описаны строками. Сервер требует ISO-время с UTC-смещением на границе минуты. Стенд вернул 400 для локального `HH:mm` и 200 для UTC. Клиент отправляет UTC и показывает время в зоне аккаунта.
- Автоматические проверки на Node.js 24.23.0. ESLint для `src` и `__tests__`, `tsc --noEmit`, `jest --ci --runInBand` прошли. 34 теста проверяют, среди прочего, два независимых дня, ошибки API и ввода, пагинацию, смену аккаунта, сохранение исходного дедлайна и переходы летнего времени.
- Ревью `critical_review` (`gpt-6.2-astra`) проверило изоляцию аккаунтов и сохранение дат. При смене местной даты черновик остаётся привязан к своей дате и перед записью требует повторного выбора. Поля задачи заблокированы во время записи. Декодеры отклоняют ошибочные UUID, значения перечислений и часовые пояса.
