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
| M03 | Задачи и ввод параметров дня | готова | Слита в master (`2f1e42d`). ESLint, TypeScript, 34 теста Jest и Mobile CI прошли. Принята на стенде и эмуляторе Android 17. Роли и сценарии проверки приведены ниже. [PR Android #4](https://github.com/balconyRewrap/dayflow-frontend/pull/4) |
| M04 | Сегодня, утренний обзор и риски | готова | Слита в `master` на `9ea6237`. Интеграцию выполнил `complex_development` (`gpt-6.2-sol`, high по конфигурации роли). ESLint, TypeScript, 40 тестов Jest, стенд и эмулятор Android 17 прошли. [PR Android #5](https://github.com/balconyRewrap/dayflow-frontend/pull/5) · [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/5#pullrequestreview-6189130177) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47336867276) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47336781696) |
| M05 | Предпросмотр, альтернативы и подтверждение | готова | Слита в `master` на `1159de0`. ESLint, TypeScript, 50 тестов Jest, стенд и Android 17 прошли. [PR Android #6](https://github.com/balconyRewrap/dayflow-frontend/pull/6) · [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/6#pullrequestreview-6194017259) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47392159202) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47392147566) |
| M06 | Ассистент и запись речи | готова | `complex_development` (`gpt-6.2-sol`, high); 63 теста, TypeScript, ESLint, CI и Android 17 прошли. Реальные STT и LLM проверены с записью APK. Слито в `master` на `fae40a4`. [PR Android #7](https://github.com/balconyRewrap/dayflow-frontend/pull/7) · [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/7#pullrequestreview-6205461199) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47531952369) |
| M07 | Выполнение и перепланирование | на ревью | Коммит Gemini 4 Hydrogen (Medium) `6e45852`, исправления `complex_development` (`gpt-6.2-sol`, high), проверка `critical_review` (`gpt-6.2-astra`, medium). После объединения с `origin/master` (PR #7 / M06) 80 тестов Jest, TypeScript и ESLint прошли на `b339ccd`. Серверный контракт обновлён через [backend PR #3](https://github.com/balconyRewrap/dayflow-backend/pull/3) и [#4](https://github.com/balconyRewrap/dayflow-backend/pull/4). |
| M08 | Локальные уведомления Android | на ревью | Ветка `feat/m08-notifications`. Реализовано Gemini 4 Hydrogen (Medium): каналы Android, категория действий (`Completed`, `On track`, `Need more time`), утреннее напоминание с переходом в Today, интервалы ~30 минут и конец блока, дедупликация, отмена при паузе/завершении/выходе и защита от устаревших ответов. Прошли ESLint, TypeScript и 84 из 84 тестов Jest (12 suites). Проверка на физическом телефоне ожидает M09. |
| M09 | APK и сквозная приёмка | ожидает | Зависит от M06 и M08. Для приёмки нужны доступный телефону HTTPS-стенд и физический Android. Локальный backend доступен по `http://127.0.0.1:8000`. Повторная проверка от 2026-12-03 показала в `adb devices -l` только эмулятор `emulator-5554`. |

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
- Модели M03. Первую часть подготовил `routine_development` (`gpt-6-luna`, high), после лимита модели работу завершил `complex_development` (`gpt-6.2-sol`, high по конфигурации роли). Повторное ревью `critical_review` (`gpt-6.2-astra`) прошло для `95b5110`. [Ревью](https://github.com/balconyRewrap/dayflow-frontend/pull/4#pullrequestreview-6178492057) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47202171734) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47202158467)
- Эмулятор `DayFlow_API_37`, Android 17, API 37. Проверено создание, повторное открытие, редактирование, завершение и восстановление задачи. Backend подтвердил дедлайн в часовом поясе аккаунта, сохранение исходной оценки и параметры двух дат, включая занятое окно, подтверждённый пустой день, энергию и разные бюджеты. В локальном debug APK использован исходный код `95b5110` со встроенным JS. Для прогона временно отключено предупреждение Expo о недоступном DevTools, перекрывавшее элементы формы. После прогона зависимость восстановлена, тестовый аккаунт удалён. Ошибки ввода и API проверены тестами Jest. Один локальный тест достиг таймаута во время параллельной проверки эмулятора, изолированный повтор и затем все 34 теста прошли.

### Стендовая проверка M04

- API 1.0.0. Проверены пустой обзор, обновление после check-in и сохранение настроек утреннего напоминания. Для отдельного тестового аккаунта подготовлены прошедший учебный блок с будущим дедлайном и другая задача с просроченным дедлайном. `GET /reminders/{date}` вернул `awaiting_feedback` без сессии, а `GET /briefing/{date}` вернул `overdue` для другой задачи. Идентификаторы плана, ревизии и блока совпали.
- Три тестовые завершённые учебные сессии дали сводку из трёх сопоставимых примеров. Отключение персонализации скрыло её, повторное включение вернуло. `POST /history/clear` очистил сводку, сохранил задачи и подтверждённый план. Тестовый аккаунт удалён.
- Повторная стендовая проверка 2026-12-04. Windows зарезервировала порт PostgreSQL 55432. Стенд восстановлен на существующем томе через локальный порт 55479, адрес API остался `http://127.0.0.1:8000`. Повторно проверены все сценарии выше. Очистка истории отклонила ожидающее AI-предложение и сохранила активный план.
- Ревью `critical_review` (`gpt-6.2-astra`) проверило изоляцию аккаунтов, возврат из настроек, обработку дат и совпадение ревизии прогресса. После ревью Today перечитывает состояния при наступлении дедлайна и окончании блока. Подтверждение очистки объясняет, что ожидающие AI-предложения будут отклонены. Повторное ревью прошло.
- Jest на Node.js 24.23.0. Все 40 тестов прошли после повтора. Первый прогон на Windows завершил 39 тестов из 40, один тест перехода из check-in достиг таймаута во время фоновой сборки. Повтор прошёл за 4,3 с. Добавлены проверки блокировки навигации во время записи настроек, раздельных временных переходов и подтверждения очистки истории.
- Эмулятор Android 17 (API 37). Debug APK исходников `16e653e`, SHA-256 `d464caf4fdb9b622cba99908d75811537b6854a5a4d371a2fc67223f865011a0`. Проверены старт на Today, пустой день, разные предупреждения, обновление после check-in, сохранение времени напоминания, отказ от персонализации, отмена и явное подтверждение очистки. Прогон завершился выходом из аккаунта и удалением тестовых данных. Перед успешным повтором пришлось закрыть системное окно ANR Pixel Launcher и уменьшить плотность эмулятора до 300 dpi, чтобы предупреждение Expo не перекрывало кнопку. Плотность восстановлена после проверки.

### Стендовая проверка M05

- API 1.0.0. Для временного аккаунта подтверждены ручной черновик с нераспределённой нагрузкой, изменение и закрепление блока, повтор с тем же `Idempotency-Key`, отклонение и отказ устаревшему черновику (409). Закреплённый блок сохраняется сервером при создании следующего черновика без передачи его ID.
- Генерация без подтверждения внешней обработки вернула 403. После подтверждения сервер без ключа LLM вернул `provider_unavailable` (503). Сохранённый план сохранил идентификатор и ревизию после отказов. Тестовые данные удалены.
- Дополнительно стенд подтвердил привязку ключа идемпотентности к данным запроса и требование передать точные ID задач для явного согласия на работу после дедлайна. При отсутствии согласия подтверждённый план сохранился. На изолированной тестовой базе backend прошли 22 теста планирования и ассистента.
- После согласованного перезапуска только Django с серверным `.env` PostgreSQL продолжил работать на порту 55479, а `/readyz` по `http://127.0.0.1:8000` вернул 200. В изолированной тестовой базе прошли все 43 теста backend. `scripts/api_demo.py` дошёл до подтверждения перепланирования. Тестовый аккаунт удалён.
- Проверены реальные провайдеры после явного согласия тестового аккаунта. `POST /plans/generate` вернул 200 и один валидированный черновик за 4,2 с, оставив активный план без изменений. После установки FFmpeg в WSL `POST /assistant/transcribe` принял синтетический M4A/AAC и вернул правильную фразу за 2,4 с. Для M06 отдельно нужен прогон с записью из Android. Тестовый аккаунт удалён.
- На Node.js 24.23.0 независимо повторены ESLint без предупреждений, TypeScript и Jest. Прошли все 46 тестов. Регрессии охватывают отдельно согласие и генерацию, альтернативы, позднюю работу, закреплённые блоки, повтор сохранения и подтверждения, отклонение и отказ сервера.
- Первичный прогон APK `8438850` на эмуляторе Android 17 прошёл ручной предпросмотр, редактирование, закрепление и подтверждение, отклонение с сохранением прежней ревизии и обновление Today. Отдельный прогон через интерфейс сохранил явное согласие, получил черновик от реального LLM на сервере и отклонил его. Активный план при генерации и отклонении оставался пустым.
- Начальное независимое ревью выполнил `gpt-6.2-sol` (`medium`). Роль `critical_review` на `gpt-6.2-astra` не завершилась из-за лимита квоты. Ревью выявило потерю явно одобренных разблокировок при повторном редактировании, неизвестные названия задач вне первой страницы и два сценария восстановления после ошибок записи.
- Для `558a3d1` повторное ревью прошло. ESLint без предупреждений, TypeScript и 50 из 50 тестов прошли при независимом повторе. Отдельно проверены повторное редактирование с сохранением явно одобренной разблокировки, повтор подтверждения после HTTP 429 с тем же payload и ключом, восстановление после потери ответа PATCH и загрузка названий задач за пределами обзора.
- Повторный прогон APK `558a3d1` на эмуляторе Android 17 прошёл весь ручной сценарий, включая явную разблокировку, удаление блока и второй предпросмотр. Отклонение сохранило закреплённый блок в прежней подтверждённой ревизии. SHA-256 APK `dd3f7865de68d7842eafada7a4db9dd9b64b60e33b94ab6fb71fcb7af80b24e8`.

### Проверка M06

- Модель интеграции `complex_development` — `gpt-6.2-sol`, high по конфигурации роли. CLI не показал отдельно фактический вариант. Автоматически на Node.js 24.23.0 прошли 60 тестов, TypeScript и ESLint без предупреждений. Проверены отказ в микрофоне, сохранение записи для повтора STT при сбое, редактирование перед явной отправкой, отмена и повтор подтверждения, очистка записи при уходе с экрана и следующий запуск.
- Expo prebuild добавил Android-разрешение `RECORD_AUDIO`. Запись и воспроизведение в фоне отключены. Стенд с серверным `.env` и `ffprobe` принял синтетический M4A.
- После исчерпания квоты роли `critical_review` на `gpt-6.2-astra` независимое ревью и повтор выполнил `gpt-6.2-sol` (`medium`). Исправлены три замечания. Комбинированное подтверждение явно называет план и изменения, предпросмотр показывает удаление блоков, а отправка текста удаляет оставшуюся запись. API 1.0.0, `assistant_messages_create`, возвращает проверенные строки времени с пробелом вместо `T` и смещением `+0000`. Android нормализует оба варианта при чтении предложения.
- После исправлений повторено 63 теста Jest. Первый параллельный прогон достиг таймаута одного теста, повтор прошёл за 6,1 с.
- На Android 17 отказ в разрешении оставил текстовое поле рабочим. Эмулятор записал синтетическую фразу через виртуальный микрофон. Первый запрос M4A вернул 415. Multipart формируется с явным `audio/mp4`, проверкой границы и отменой в рамках сессии. После исправления повторно прошли все 63 теста, TypeScript и ESLint.
- Итоговый debug APK SHA-256 `3c57f46a54c3c7a386de51afa6b095fea2a737e09fc491e2da28a4ea0b56a98e` на эмуляторе Android 17 записал AAC/M4A. `ffprobe` подтвердил формат, реальный STT вернул фразу, локальный файл удалён. После редактирования текста реальный LLM предложил задачу; API показывал ноль задач до явного подтверждения и одну задачу с ожидаемыми названием и 30 минутами после него. [Ревью текущего коммита](https://github.com/balconyRewrap/dayflow-frontend/pull/7#pullrequestreview-6205461199) · [CI PR](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47531952369) · [CI push](https://github.com/balconyRewrap/dayflow-frontend/actions/runs/47531947869).

### Уточнение контракта для M07 и удаления аккаунта

- API 1.0.0 на `a1a4213`. `sessions_finish_create` в снимке объявляет `TransitionInput`, сервер использует `FinishInput` и требует `outcome`. `sessions_self_reports_create` объявляет `StartInput`, сервер требует `active_minutes` и `outcome` из `SelfReportInput`. `sessions_cancel_create` объявляет `TransitionInput`, сервер принимает `reason` из `CancelInput`.
- Отдельный PR обновляет описания запросов и документирует тело `me_destroy`. Поведение работающего стенда сохраняется. В checkout backend прошли 45 тестов, Ruff и строгая проверка OpenAPI. Изменились ровно четыре операции схемы. [PR backend #3](https://github.com/balconyRewrap/dayflow-backend/pull/3)


### Стендовая проверка M07

- Снимок `openapi.yaml` обновлён по живому `GET /api/v1/schema` после слияния PR backend #3 (уточнены `sessions_finish_create`, `sessions_self_reports_create`, `sessions_cancel_create`, `me_destroy`).
- API 1.0.0 на `http://127.0.0.1:8000`: проверены `sessions/start` (201), `sessions/current` (200), `pause`/`resume`/`finish` (200), `sessions/self-reports` (`ended_at: null`, `remaining_minutes: 15`) и `progress-check-ins` (`hints: ['extend', 'replan']`, `session: null`), с последующим удалением тестового аккаунта (`DELETE /me` -> 204).
- Автоматические проверки на Node.js: `eslint src __tests__` (0 ошибок), `tsc --noEmit` и `jest --ci --runInBand` (9 наборов, 56 из 56 тестов) прошли после исправлений по итогам `critical_review` (режим `pro`).
- Эмулятор `DayFlow_API_37` (Android 17, API 37): debug APK собран из `D:\d7` и проверен с живым backend (`http://127.0.0.1:8000` через `adb reverse`): старт сессии -> пауза -> перезапуск процесса и восстановление `Paused` -> завершение сессии (`Session finished. Task still open.`). Тестовый аккаунт удалён.
- Для устранения потери остатка при гонке `preserve_remaining` сохраняет значение задачи в транзакции backend; повтор с прежним ключом не переписывает последующие правки. [Backend PR #4](https://github.com/balconyRewrap/dayflow-backend/pull/4) слит на `7f46779`, 49 тестов PostgreSQL и CI прошли, оркестратор повторил 12 целевых тестов. После перезапуска только Django `/readyz` вернул `ready`, снимок OpenAPI совпал с живой схемой (SHA-256 `ca2e77e4f65d5f0a9916c78fd44f821b241a4dbaa73a1bf368bccc87218228ba`).
- После исправлений `complex_development` (`gpt-6.2-sol`, high) прошли 67 тестов Jest, TypeScript и ESLint до объединения с M06. `critical_review` (`gpt-6.2-astra`, medium) проверил сохранение самоотчёта между запусками, разделение аккаунтов, повреждённую защищённую запись и атомарность backend. Проверка общего APK с M06 ещё предстоит.
