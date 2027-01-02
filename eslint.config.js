import js from '@eslint/js'
import disclosureTriggers from './scripts/eslint/disclosure-triggers.js'
import appShortcuts from './scripts/eslint/app-shortcuts.js'
import itemNewline from './scripts/eslint/item-newline.js'
import nativeUi from './scripts/eslint/native-ui.js'
import objectParams from './scripts/eslint/object-params.js'
import testDeterminism from './scripts/eslint/test-determinism.js'
import stylistic from '@stylistic/eslint-plugin'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import tailwind from 'eslint-plugin-better-tailwindcss'

// A specifier into another folder: one that climbs with ../ or descends with ./<folder>/.
const OTHER_FOLDER = /^(\.\.\/|\.\/.*\/)/
const USE_ALIASES = 'Import a file in another folder through the package.json aliases: #<folder>/<file>.ts for apps/server/, #web-<folder>/<file> for apps/web/src/.'

const ICON_PACKAGES = /^(?!@tabler\u002ficons-react(?:\u002f|$))(?:lucide(?:-react)?|phosphor-react|react-feather|@fortawesome|(?![.#])[^\u002f]*icon[^\u002f]*|@[^\u002f]+\u002f[^\u002f]*icon[^\u002f]*)/
const ICON_LIBRARIES = new RegExp(`${ICON_PACKAGES.source}(?:\\u002f|$)`)
const ICON_SUBPATH = new RegExp(`${ICON_PACKAGES.source}\\u002f`)
const ICON_MESSAGE = 'Use Tabler and identity icons from #web-shared/icons.tsx instead of another icon library.'
const ICON_IMPORT = {
  regex: ICON_LIBRARIES.source,
  message: ICON_MESSAGE,
}
const ICON_TEMPLATE = `:matches([expressions.length=0][quasis.0.value.cooked=${ICON_LIBRARIES}], [quasis.0.value.cooked=${ICON_SUBPATH}])`
const LAZY_ICON_IMPORT = {
  selector: [
    `ImportExpression[source.value=${ICON_LIBRARIES}]`,
    `ImportExpression > TemplateLiteral.source${ICON_TEMPLATE}`,
    `CallExpression[callee.name="require"][arguments.0.value=${ICON_LIBRARIES}]`,
    `CallExpression[callee.name="require"] > TemplateLiteral.arguments:first-child${ICON_TEMPLATE}`,
    `TSImportType[argument.literal.value=${ICON_LIBRARIES}]`,
    `TSExternalModuleReference[expression.value=${ICON_LIBRARIES}]`,
  ].join(', '),
  message: ICON_MESSAGE,
}

const PUSH_IMPORT = {
  regex: '^web-push$',
  message: 'Send push and generate its keys through apps/server/notifications/send.ts.',
}

const IMPORT_RESTRICTIONS = [
  LAZY_ICON_IMPORT,
  {
    selector: 'ImportSpecifier[imported.name="monitorEventLoopDelay"]',
    message: 'Measure the event loop with sampleLoopDelay in apps/server/diagnostics/loop-delay.ts; monitorEventLoopDelay loses a stop around each reset.',
  },
  {
    selector: `ImportExpression[source.value=${OTHER_FOLDER}]`,
    message: USE_ALIASES,
  },
  {
    selector: `TSImportType[argument.literal.value=${OTHER_FOLDER}]`,
    message: USE_ALIASES,
  },
]

const RUNNER_CODE = [
  'apps/server/agents/{agent-command,agent-session,claude,claude-intake,claude-tools,codex,codex-processes,native-session,pi,stop-child}.ts',
  'apps/server/runner/{frames,history,link,program,server,sessions}.ts',
]
const OTHRYS_STATE_IMPORT = {
  regex: '^#(?!agents/|runner/|diagnostics/|app/run-process|store/(?:paths|storage|file-identity|local-socket|errors)|tasks/model|workers/session-seam|oracle/text)',
  allowTypeImports: true,
  message: 'This file also runs in the runner, which holds nothing of Othrys\'s state: pass what it needs when the session opens.',
}

const GITHUB_API = 'apps/server/github/api.ts'
const RAW_GH_RESTRICTIONS = [
  {
    selector: ':matches(Property[key.name="command"] > Literal.value, CallExpression[callee.name=/^(?:exec|spawn)/] > Literal.arguments:first-child)[value=/^gh(?:-axi)?$/]',
    message: `Call GitHub through githubApi in ${GITHUB_API}, which reads for free when nothing changed and stops while GitHub refuses.`,
  },
]

const KEEP_AWAKE_MAC = 'apps/server/hypnos/keep-awake-mac.ts'
const RAW_CAFFEINATE_RESTRICTION = {
  selector: 'Literal[value=/caffeinate$/]',
  message: `Hold idle sleep through createKeepAwake; only ${KEEP_AWAKE_MAC} starts its owned inhibitor.`,
}

const QUEUE_UPDATES = 'apps/server/titan/queue-updates.ts'
const UPDATES_QUEUE = [
  QUEUE_UPDATES,
  'apps/server/titan/wake-items.ts',
  'apps/server/titan/wake-observations.ts',
  'apps/server/titan/context-notes.ts',
]
const SECOND_UPDATES_QUEUE_RESTRICTION = {
  selector: ':matches(ObjectExpression > Property[key.name="type"][value.value="titan.wakes-observed"], AssignmentExpression[left.property.name="contextNotes"], CallExpression[callee.property.name=/^(?:push|unshift|splice)$/][callee.object.property.name="contextNotes"])',
  message: `A Titan has one updates queue: put an item in it through queueUpdates in ${QUEUE_UPDATES}.`,
}

const FLUSH = 'apps/server/store/flush.ts'
const LOCAL_REQUEST = 'apps/server/connection/local-request.ts'
const RAW_HTTP_RESTRICTION = {
  selector: 'ImportDeclaration[source.value="node:http"] > ImportSpecifier[imported.name=/^(?:get|request)$/]',
  message: `Send local HTTP through localRequest in ${LOCAL_REQUEST}, which supports the recorded Unix socket and loopback TCP.`,
}
const RAW_FLUSH_RESTRICTION = {
  selector: 'ImportSpecifier[imported.name=/^(?:fsyncSync|fdatasyncSync)$/]',
  message: `Confirm a write through flushFile in ${FLUSH}, so a stop can say how long it waited for the disk.`,
}

const HOT_PATH_MESSAGE = 'Keep whole-state work off the message, live-chat and connection paths: read what this one message needs.'
const HOT_PATH_RESTRICTIONS = [
  {
    selector: 'CallExpression[callee.object.name="Object"][callee.property.name=/^(?:values|entries|keys)$/][arguments.0.property.name=/^(?:cards|sessions)$/]',
    message: HOT_PATH_MESSAGE,
  },
  {
    selector: 'CallExpression:matches([callee.name=/^(?:structuredClone|readdirSync)$/], [callee.property.name=/^(?:structuredClone|readdirSync)$/])',
    message: HOT_PATH_MESSAGE,
  },
]

const HOT_PATH = [
  'apps/server/messages/send-cli.ts',
  'apps/server/messages/chat-queue.ts',
  'apps/server/chat/chat-messages.ts',
  'apps/server/chat/log-capture.ts',
  'apps/server/chat/log-read.ts',
  'apps/server/chat/log-rows.ts',
  'apps/server/chat/log-cli.ts',
  'apps/server/app/server-state.ts',
]

const STYLED_WEB = ['apps/web/**/*.{ts,tsx}']

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const PALETTE_COLOR = `(?:(?:${PALETTE})-\\d+|white|black)`
const COLOR_UTILITIES = 'bg|text|border|border-[xytblrse]|ring|ring-offset|inset-ring|outline|fill|stroke|from|via|to|divide|accent|caret|decoration|shadow|inset-shadow|drop-shadow|text-shadow|placeholder'

const FIXED_STYLE_VALUE = ':matches([value.type="Literal"], [value.type="UnaryExpression"][value.argument.type="Literal"], [value.type="TemplateLiteral"][value.expressions.length=0])'
const STYLE_RESTRICTIONS = [
  {
    selector: 'JSXAttribute[name.name="style"]:not([value.type="JSXExpressionContainer"]), JSXAttribute[name.name="style"] > JSXExpressionContainer > :not(CallExpression[callee.name="runtimeStyle"])',
    message: 'Use theme classes for fixed styles and runtimeStyle for measured geometry or owner-selected sizes.',
  },
  {
    selector: `CallExpression[callee.name="runtimeStyle"] > ObjectExpression > Property${FIXED_STYLE_VALUE}, CallExpression[callee.name="applyRuntimeStyle"] > ObjectExpression > Property:matches([computed=false][key.name="values"], [key.value="values"]) > ObjectExpression > Property${FIXED_STYLE_VALUE}`,
    message: 'Fixed values belong in the theme or a shared component; runtimeStyle accepts computed values only.',
  },
]

const CLASS_SELECTORS = {
  extends: [
    {
      kind: 'variable',
      name: '.*',
      match: [
        { type: 'strings' },
        { type: 'objectValues' },
      ],
    },
  ],
}

const ARBITRARY_CLASSES = [
  {
    pattern: '(?:^|:)!?(?:[a-zA-Z0-9-]+-\\[.*\\]|\\[[a-zA-Z0-9_-]+:.+\\])(?:/[^:]+)?!?$',
    message: 'Use a theme token or a shared utility instead of an arbitrary value.',
  },
  {
    pattern: '/\\[(?:.*\\]!?|[^\\[\\]]*)$',
    message: 'Use a theme token or a shared utility instead of an arbitrary value.',
  },
  {
    pattern: '(?:^|:)!?(?:[a-zA-Z0-9-]+-\\[[^\\[\\]]*|\\[[a-zA-Z0-9_-]+:[^\\[\\]]*)$',
    message: 'Keep class names complete; computed values belong in runtimeStyle.',
  },
]

const STANDARD_CLASSES = [
  {
    pattern: '(?:^|:)!?font-(?:thin|extralight|light|semibold|extrabold|black|label|\\((?:number|weight):[^)]+\\))!?$',
    message: 'Use one of the three weights: font-normal, font-medium or font-bold.',
  },
  {
    pattern: '(?:^|:)!?text-(?:xs|sm|base|lg|xl|[2-9]xl|\\(length:[^)]+\\))(?:/.+)?!?$',
    message: 'Use a size from the type scale: text-meta, text-ui, text-code, text-chat, text-pane or text-workspace.',
  },
  {
    pattern: `(?:^|:)!?(?:${COLOR_UTILITIES})-(?:${PALETTE_COLOR}|\\((?:color:)?--color-${PALETTE_COLOR}\\))(?:/.+)?!?$`,
    message: 'Use a color token from the theme, not a Tailwind palette color.',
  },
  {
    pattern: '(?:^|:)!?(?:duration-(?!base!?$)|delay-|ease-(?!ui!?$)).+$',
    message: 'Every transition uses the theme duration and easing: duration-base and ease-ui, or the defaults.',
  },
]

const HOVER_HANDLER = /^on(?:Mouse(?:Enter|Leave|Over|Out|Move)|Pointer(?:Enter|Over))(?:Capture)?$/
const HOVER_RESTRICTION = {
  selector: [
    `JSXAttribute[name.name=${HOVER_HANDLER}]`,
    `JSXSpreadAttribute > ObjectExpression > Property:matches([computed=false][key.name=${HOVER_HANDLER}], [key.value=${HOVER_HANDLER}])`,
  ].join(', '),
  message: 'Use hover: for hover styles and keep every action reachable by tap.',
}

const DOM_STYLE_RESTRICTION = {
  selector: 'MemberExpression:matches([property.name="style"], [computed=true][property.value="style"])',
  message: 'Use classes for fixed values and applyRuntimeStyle for computed DOM geometry.',
}

const CHIP_CLASSES = /^(?=(?:.*\s)?rounded-full(?:\s|$))(?=(?:.*\s)?border(?:-|\s|$))(?=(?:.*\s)?px-)/
const CHIP_RESTRICTION = {
  selector: `:matches(Literal[value=${CHIP_CLASSES}], TemplateElement[value.raw=${CHIP_CLASSES}])`,
  message: 'Use Chip, ChipButton, ChipLink or AddChip from #web-shared/ui/chip.tsx instead of writing a chip by hand.',
}

const FILTER_BUTTON = 'apps/web/src/shared/ui/filter-button.tsx'
const FILTER_RESTRICTION = {
  selector: 'JSXAttribute[name.name=/^(?:name|icon)$/][value.value="filter"]',
  message: 'Use FilterButton from #web-shared/ui/filter-button.tsx, with FilterChoices and FilterChip from filter-choices.tsx for what it holds.',
}

const RUNTIME_STYLE = 'apps/web/src/shared/ui/runtime-style.ts'
const SCREEN_AWAKE = 'apps/web/src/voice/screen-awake.ts'
const WAKE_LOCK_RESTRICTION = {
  property: 'wakeLock',
  message: 'Keep dictation awake through useScreenAwake in #web-voice/screen-awake.ts.',
}
const CLIPBOARD = 'apps/web/src/shared/clipboard.ts'
const CLIPBOARD_RESTRICTION = {
  object: 'navigator',
  property: 'clipboard',
  message: `Copy with CopyButton from #web-shared/ui/copy-button.tsx, which shows the check mark or the failure; anything else writes through writeClipboard in ${CLIPBOARD}.`,
}
const NOTIFICATION_BROWSER = 'apps/web/src/notifications/browser.ts'
const NATIVE_NOTIFICATION_RESTRICTION = {
  property: 'othrysNotifications',
  message: 'Use the device notification adapter in #web-notifications/browser.ts; the Android bridge belongs in browser.android.ts.',
}
const NOTIFICATION_RESTRICTIONS = [
  {
    object: 'navigator',
    property: 'serviceWorker',
    message: 'Use the device notification adapter in #web-notifications/browser.ts.',
  },
  {
    object: 'Notification',
    property: 'requestPermission',
    message: 'Request notification permission through #web-notifications/browser.ts.',
  },
  {
    object: 'Notification',
    property: 'permission',
    message: 'Read notification permission through #web-notifications/browser.ts.',
  },
]
const PROMISE_RESTRICTION = {
  object: 'Promise',
  property: 'withResolvers',
  message: 'Use an ordinary Promise constructor; Othrys supports browsers before Promise.withResolvers.',
}
const SHORTCUTS = 'apps/web/src/shared/shortcuts.ts'

const CLOCK_MESSAGE = "Give the code a fixed time (new Date('2026-01-05T10:00:00Z') or a now option): the real clock makes the result depend on when the test runs."
const SLEEP_MESSAGE = 'Wait for the condition itself (until with a check, expect.poll or a promise the code settles), not for time: a fixed delay passes or fails with machine load.'
const FAKE_TIMERS_MESSAGE = 'Fake time only through useFakeClock from tests/setup/clock.ts, extended there when a test needs more: a fake clock set up in one test misses the real timers the code still runs.'
const FROZEN_PAGE_MESSAGE = "Freeze a page's date with freezePageDate from tests/setup/clock.ts: beside useFakeClock, Playwright's own fixed time can stop every timer of the page, depending on today's date."
const OWN_MOCK_MESSAGE = 'Run Othrys modules for real and fake only what Othrys does not own (agent CLIs, the network, the platform) at its boundary, so the test checks the app instead of the mock.'
const TIMEOUT_MESSAGE = 'Keep the default time limit: a longer one hides a slow or missed condition. Wait on what the test needs, or make the code faster.'

const HOME_DELETE_RESTRICTION = {
  selector: 'CallExpression[callee.name=/^(?:rm|rmSync)$/]:has(Property[key.name="recursive"]):has(CallExpression[callee.name=/^(?:othrysHome|scratchHome)$/], MemberExpression[property.name="OTHRYS_HOME"])',
  message: 'Delete a folder under the home with removeScratch from tests/setup/scratch.ts. It refuses a path outside the scratch folder, such as the home of whoever runs the tests.',
}
const TEST_RESTRICTIONS = [
  HOME_DELETE_RESTRICTION,
  {
    selector: 'CallExpression[callee.object.name=/^(?:Date|performance)$/][callee.property.name="now"], NewExpression[callee.name="Date"][arguments.length=0]',
    message: CLOCK_MESSAGE,
  },
  {
    selector: [
      'CallExpression:matches([callee.name=/^(?:setTimeout|setInterval)$/], [callee.property.name=/^(?:setTimeout|setInterval|waitForTimeout)$/])',
      'ImportDeclaration[source.value=/^(?:node:)?timers(?:.promises)?$/] > ImportSpecifier[imported.name=/^(?:setTimeout|setInterval)$/]',
    ].join(', '),
    message: SLEEP_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.object.name="vi"][callee.property.name=/^(?:useFakeTimers|setSystemTime|advanceTimers[A-Za-z]*|runAllTimers[A-Za-z]*|runAllTicks|runOnlyPendingTimers[A-Za-z]*|runToLastTimer[A-Za-z]*)$/]',
    message: FAKE_TIMERS_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.property.name="setFixedTime"]',
    message: FROZEN_PAGE_MESSAGE,
  },
  {
    selector: 'CallExpression[callee.object.name="vi"][callee.property.name=/^(?:mock|doMock)$/]:matches([arguments.0.value=/^[.#]/], [arguments.0.source.value=/^[.#]/])',
    message: OWN_MOCK_MESSAGE,
  },
  {
    selector: [
      'CallExpression:matches([callee.name=/^(?:test|it)$/], [callee.object.name=/^(?:test|it)$/]) > :not(:function):nth-child(3)',
      'CallExpression[callee.name=/^(?:before|after)(?:All|Each)$/] > :nth-child(2)',
      'CallExpression:matches([callee.name=/^(?:test|it|describe|until)$/], [callee.object.name=/^(?:test|it|describe)$/], [callee.object.name="expect"][callee.property.name="poll"], [callee.object.name="vi"][callee.property.name=/^(?:waitFor|waitUntil|setConfig)$/], [callee.property.name=/^(?:waitFor[A-Za-z]*|to(?:Be(?:Attached|Checked|Disabled|Editable|Empty|Enabled|Focused|Hidden|InViewport|Visible)|Contain(?:Class|Text)|Have(?:Accessible[A-Za-z]*|Attribute|Class|Count|CSS|Id|JSProperty|Role|Screenshot|Text|Title|URL|Values?)|Pass))$/]) > ObjectExpression > Property[key.name=/^(?:timeout|timeoutMs|testTimeout|hookTimeout)$/]',
      'CallExpression[callee.property.name=/^setDefault(?:Navigation)?Timeout$/]',
    ].join(', '),
    message: TIMEOUT_MESSAGE,
  },
]

const WEB_SYNTAX_RESTRICTIONS = [
  ...IMPORT_RESTRICTIONS,
  ...STYLE_RESTRICTIONS,
  CHIP_RESTRICTION,
  FILTER_RESTRICTION,
  DOM_STYLE_RESTRICTION,
  HOVER_RESTRICTION,
]

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'dist.next.*/**',
      'dist.old/**',
      '.vitest/**',
      'node_modules/**',
      'apps/mobile/android/**',
      'apps/.build/**',
      'apps/desktop/build/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: [
      'apps/server/**',
      'apps/desktop/**',
      'apps/mobile/**',
      'scripts/**',
      'tests/**',
      '*.js',
      '*.ts',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['apps/web/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: STYLED_WEB,
    plugins: { 'better-tailwindcss': tailwind },
    settings: {
      'better-tailwindcss': {
        entryPoint: './apps/web/src/index.css',
        selectors: {
          extends: [
            {
              kind: 'callee',
              path: '^(?:.*\\.)?classList\\.(?:add|remove|toggle|replace|contains)$',
              match: [{ type: 'strings' }],
            },
            {
              kind: 'attribute',
              name: '^(?:class|.*ClassName)$',
            },
            {
              kind: 'variable',
              name: '^(?:.*CLASSES|.*_CLASS|.*_TONE|.*ClassName|.*Classes|QUESTION_HEADLINE|QUESTION_SOURCE|VARIANTS|SIZES|ROWS|BADGE_COLORS|SETTING_STACK|appearance|tone|border|selection|layout|fill|button|color|vertical|variant|tones|wrapping|size|position|classes|className)$',
              match: [
                { type: 'strings' },
                { type: 'objectValues' },
              ],
            },
          ],
        },
      },
    },
  },
  {
    files: STYLED_WEB,
    rules: {
      'better-tailwindcss/enforce-consistent-class-order': 'error',
      'better-tailwindcss/no-restricted-classes': [
        'error',
        {
          selectors: CLASS_SELECTORS,
          restrict: [
            ...ARBITRARY_CLASSES,
            ...STANDARD_CLASSES,
          ],
        },
      ],
    },
  },
  {
    plugins: {
      '@stylistic': stylistic,
      othrys: {
        rules: {
          'disclosure-triggers': disclosureTriggers,
          'app-shortcuts': appShortcuts,
          'object-params': objectParams,
          'item-newline': itemNewline,
          'native-ui': nativeUi,
          'test-determinism': testDeterminism,
        },
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-syntax': [
        'error',
        LAZY_ICON_IMPORT,
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ICON_IMPORT,
            PUSH_IMPORT,
          ],
        },
      ],
      'othrys/object-params': 'error',
      'curly': [
        'error',
        'all',
      ],

      // Formatting. Every rule here is auto-fixable except max-len: run `pnpm lint:fix`.
      '@stylistic/quotes': [
        'error',
        'single',
        { avoidEscape: true },
      ],
      '@stylistic/jsx-quotes': [
        'error',
        'prefer-double',
      ],
      '@stylistic/semi': [
        'error',
        'never',
      ],
      '@stylistic/member-delimiter-style': [
        'error',
        {
          multiline: { delimiter: 'none' },
          singleline: {
            delimiter: 'semi',
            requireLast: false,
          },
        },
      ],
      '@stylistic/comma-dangle': [
        'error',
        'always-multiline',
      ],
      '@stylistic/indent': [
        'error',
        2,
      ],
      '@stylistic/arrow-parens': [
        'error',
        'as-needed',
      ],
      '@stylistic/brace-style': [
        'error',
        '1tbs',
        { allowSingleLine: false },
      ],
      '@stylistic/max-len': [
        'error',
        {
          code: 100,
          ignoreUrls: true,
          ignoreStrings: true,
          ignoreTemplateLiterals: true,
          ignoreRegExpLiterals: true,
          ignoreComments: true,
        },
      ],
      '@stylistic/newline-per-chained-call': [
        'error',
        { ignoreChainWithDepth: 2 },
      ],
      '@stylistic/no-multiple-empty-lines': [
        'error',
        {
          max: 1,
          maxEOF: 0,
          maxBOF: 0,
        },
      ],
      '@stylistic/no-trailing-spaces': 'error',
      '@stylistic/padded-blocks': [
        'error',
        'never',
      ],
      '@stylistic/lines-between-class-members': [
        'error',
        'always',
        { exceptAfterSingleLine: true },
      ],

      // Breathing room: a blank line before return and around multi-line blocks.
      '@stylistic/padding-line-between-statements': [
        'error',
        {
          blankLine: 'always',
          prev: '*',
          next: 'return',
        },
        {
          blankLine: 'always',
          prev: '*',
          next: 'multiline-block-like',
        },
        {
          blankLine: 'always',
          prev: 'multiline-block-like',
          next: '*',
        },
        {
          blankLine: 'always',
          prev: 'import',
          next: '*',
        },
        {
          blankLine: 'any',
          prev: 'import',
          next: 'import',
        },
        // Stacked case labels share one body, so keep them together.
        {
          blankLine: 'any',
          prev: '*',
          next: [
            'case',
            'default',
          ],
        },
      ],

      '@stylistic/object-curly-newline': [
        'error',
        {
          ObjectExpression: {
            multiline: true,
            minProperties: 2,
            consistent: true,
          },
          ObjectPattern: {
            multiline: true,
            minProperties: 2,
            consistent: true,
          },
          TSTypeLiteral: {
            multiline: true,
            minProperties: 2,
            consistent: true,
          },
          TSInterfaceBody: {
            multiline: true,
            minProperties: 2,
            consistent: true,
          },
          ImportDeclaration: {
            multiline: true,
            consistent: true,
          },
          ExportDeclaration: {
            multiline: true,
            consistent: true,
          },
        },
      ],
      '@stylistic/object-property-newline': 'error',
      '@stylistic/array-bracket-newline': [
        'error',
        {
          multiline: true,
          minItems: 2,
        },
      ],
      '@stylistic/array-element-newline': [
        'error',
        {
          multiline: true,
          minItems: 2,
        },
      ],
      '@stylistic/function-paren-newline': [
        'error',
        'multiline-arguments',
      ],
      '@stylistic/function-call-argument-newline': [
        'error',
        'always',
      ],
      'othrys/item-newline': 'error',
    },
  },
  {
    // The app reads best with one JSX prop per line once an element spans lines.
    files: ['apps/web/**/*.tsx'],
    rules: {
      '@stylistic/jsx-max-props-per-line': [
        'error',
        {
          maximum: {
            single: 3,
            multi: 1,
          },
        },
      ],
      '@stylistic/jsx-first-prop-new-line': [
        'error',
        'multiline',
      ],
      '@stylistic/jsx-closing-bracket-location': [
        'error',
        'line-aligned',
      ],
      '@stylistic/jsx-closing-tag-location': 'error',
      '@stylistic/jsx-wrap-multilines': [
        'error',
        {
          declaration: 'parens-new-line',
          assignment: 'parens-new-line',
          return: 'parens-new-line',
          arrow: 'parens-new-line',
          condition: 'parens-new-line',
          logical: 'parens-new-line',
          prop: 'parens-new-line',
        },
      ],
    },
  },
  {
    files: [
      'apps/server/**',
      'apps/web/src/**',
      'scripts/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: OTHER_FOLDER.source,
              message: USE_ALIASES,
            },
            ICON_IMPORT,
            PUSH_IMPORT,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
      ],
    },
  },
  {
    files: RUNNER_CODE,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: OTHER_FOLDER.source,
              message: USE_ALIASES,
            },
            OTHRYS_STATE_IMPORT,
            PUSH_IMPORT,
          ],
        },
      ],
    },
  },
  {
    files: ['apps/server/notifications/send.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: OTHER_FOLDER.source,
              message: USE_ALIASES,
            },
            ICON_IMPORT,
          ],
        },
      ],
    },
  },
  {
    files: ['apps/server/**'],
    ignores: [
      GITHUB_API,
      LOCAL_REQUEST,
      KEEP_AWAKE_MAC,
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        ...RAW_GH_RESTRICTIONS,
        RAW_CAFFEINATE_RESTRICTION,
        RAW_FLUSH_RESTRICTION,
        RAW_HTTP_RESTRICTION,
      ],
    },
  },
  {
    files: [KEEP_AWAKE_MAC],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        ...RAW_GH_RESTRICTIONS,
        RAW_FLUSH_RESTRICTION,
        RAW_HTTP_RESTRICTION,
      ],
    },
  },
  {
    files: [GITHUB_API],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        RAW_CAFFEINATE_RESTRICTION,
        RAW_FLUSH_RESTRICTION,
        RAW_HTTP_RESTRICTION,
      ],
    },
  },
  {
    files: [FLUSH],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        ...RAW_GH_RESTRICTIONS,
        RAW_HTTP_RESTRICTION,
        RAW_CAFFEINATE_RESTRICTION,
      ],
    },
  },
  {
    files: HOT_PATH,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        ...HOT_PATH_RESTRICTIONS,
        ...RAW_GH_RESTRICTIONS,
        RAW_CAFFEINATE_RESTRICTION,
        RAW_FLUSH_RESTRICTION,
        RAW_HTTP_RESTRICTION,
      ],
    },
  },
  {
    files: [LOCAL_REQUEST],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        SECOND_UPDATES_QUEUE_RESTRICTION,
        ...RAW_GH_RESTRICTIONS,
        RAW_FLUSH_RESTRICTION,
        RAW_CAFFEINATE_RESTRICTION,
      ],
    },
  },
  {
    files: UPDATES_QUEUE,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        ...RAW_GH_RESTRICTIONS,
        RAW_CAFFEINATE_RESTRICTION,
        RAW_FLUSH_RESTRICTION,
        RAW_HTTP_RESTRICTION,
      ],
    },
  },
  {
    files: STYLED_WEB,
    ignores: [
      RUNTIME_STYLE,
      FILTER_BUTTON,
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...WEB_SYNTAX_RESTRICTIONS,
      ],
    },
  },
  {
    files: ['apps/web/src/shared/ui/*.{ts,tsx}'],
    ignores: [
      RUNTIME_STYLE,
      FILTER_BUTTON,
      'apps/web/src/shared/ui/outside-dismissal.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...WEB_SYNTAX_RESTRICTIONS,
        {
          selector: 'CallExpression[callee.object.name="document"][callee.property.name="addEventListener"][arguments.0.value="pointerdown"]',
          message: 'Dismiss floating controls through useOutsideDismissal in #web-shared/ui/outside-dismissal.ts so their openers stay inside.',
        },
      ],
    },
  },
  {
    files: [FILTER_BUTTON],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        ...STYLE_RESTRICTIONS,
        CHIP_RESTRICTION,
        DOM_STYLE_RESTRICTION,
        HOVER_RESTRICTION,
      ],
    },
  },
  {
    files: [RUNTIME_STYLE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        ...STYLE_RESTRICTIONS,
        HOVER_RESTRICTION,
      ],
    },
  },
  {
    files: ['apps/web/src/**'],
    ignores: [
      'apps/web/src/chat/conversation-view.tsx',
      'apps/web/src/chat/message-delivery.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: OTHER_FOLDER.source,
              message: USE_ALIASES,
            },
            ICON_IMPORT,
            {
              regex: '(?:^|/)chat-view\\.tsx$',
              importNames: ['Chat'],
              message: 'Render conversations with ChatConversation from #web-chat/conversation-view.tsx.',
            },
            {
              regex: '(?:^|/)messages\\.tsx$',
              importNames: ['Messages'],
              message: 'Render conversations with ChatConversation from #web-chat/conversation-view.tsx.',
            },
            {
              regex: '(?:^|/)chat-send\\.ts$',
              importNames: ['sendChatMessage'],
              message: 'Send messages with useMessageDelivery from #web-chat/message-delivery.ts.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/web/**'],
    ignores: [
      CLIPBOARD,
      SCREEN_AWAKE,
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        CLIPBOARD_RESTRICTION,
        WAKE_LOCK_RESTRICTION,
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: [
      CLIPBOARD,
      NOTIFICATION_BROWSER,
      SCREEN_AWAKE,
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        CLIPBOARD_RESTRICTION,
        WAKE_LOCK_RESTRICTION,
        ...NOTIFICATION_RESTRICTIONS,
        NATIVE_NOTIFICATION_RESTRICTION,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: [
      'apps/web/src/notifications/browser.android.ts',
      'apps/web/src/shared/platform.ts',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        CLIPBOARD_RESTRICTION,
        WAKE_LOCK_RESTRICTION,
        ...NOTIFICATION_RESTRICTIONS,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: [NOTIFICATION_BROWSER],
    rules: {
      'no-restricted-properties': [
        'error',
        CLIPBOARD_RESTRICTION,
        WAKE_LOCK_RESTRICTION,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: [SCREEN_AWAKE],
    rules: {
      'no-restricted-properties': [
        'error',
        CLIPBOARD_RESTRICTION,
        ...NOTIFICATION_RESTRICTIONS,
        NATIVE_NOTIFICATION_RESTRICTION,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: [CLIPBOARD],
    rules: {
      'no-restricted-properties': [
        'error',
        ...NOTIFICATION_RESTRICTIONS,
        WAKE_LOCK_RESTRICTION,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: [
      'apps/web/src/hypnos/**/*.{ts,tsx}',
      'apps/web/src/schedules/**/*.{ts,tsx}',
      'apps/web/src/shared/ui/date-time.tsx',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Intl',
          property: 'DateTimeFormat',
          message: 'Read and show clock times through #web-shared/time.ts.',
        },
        CLIPBOARD_RESTRICTION,
        WAKE_LOCK_RESTRICTION,
        ...NOTIFICATION_RESTRICTIONS,
        PROMISE_RESTRICTION,
      ],
    },
  },
  {
    files: STYLED_WEB,
    ignores: [SHORTCUTS],
    rules: { 'othrys/app-shortcuts': 'error' },
  },
  {
    files: STYLED_WEB,
    rules: {
      'no-alert': 'error',
      'othrys/native-ui': 'error',
    },
  },
  {
    files: ['tests/**/*.test.{ts,tsx}'],
    rules: {
      'othrys/test-determinism': [
        'error',
        TEST_RESTRICTIONS,
      ],
    },
  },
  {
    files: ['tests/setup/**/*.ts'],
    rules: {
      'othrys/test-determinism': [
        'error',
        [HOME_DELETE_RESTRICTION],
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/shared/ui/disclosure.ts'],
    rules: { 'othrys/disclosure-triggers': 'error' },
  },
)
