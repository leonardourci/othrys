import js from '@eslint/js'
import itemNewline from './eslint/item-newline.js'
import nativeUi from './eslint/native-ui.js'
import objectParams from './eslint/object-params.js'
import stylistic from '@stylistic/eslint-plugin'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import tailwind from 'eslint-plugin-better-tailwindcss'

// A specifier into another folder: one that climbs with ../ or descends with ./<folder>/.
const OTHER_FOLDER = /^(\.\.\/|\.\/.*\/)/
const USE_ALIASES = 'Import a file in another folder through the package.json aliases: #<folder>/<file>.ts for server/, #web-<folder>/<file> for ui/src/.'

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

const IMPORT_RESTRICTIONS = [
  LAZY_ICON_IMPORT,
  {
    selector: `ImportExpression[source.value=${OTHER_FOLDER}]`,
    message: USE_ALIASES,
  },
  {
    selector: `TSImportType[argument.literal.value=${OTHER_FOLDER}]`,
    message: USE_ALIASES,
  },
]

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
  'server/titan/send-cli.ts',
  'server/titan/chat-queue.ts',
  'server/titan/chat-messages.ts',
  'server/chat/capture.ts',
  'server/chat/read.ts',
  'server/chat/rows.ts',
  'server/chat/cli.ts',
  'server/core/server-state.ts',
]

const STYLED_WEB = ['ui/**/*.{ts,tsx}']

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

const RUNTIME_STYLE = 'ui/src/shared/ui/runtime-style.ts'
const CLIPBOARD = 'ui/src/shared/clipboard.ts'

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'dist.next.*/**',
      'dist.old/**',
      '.vitest/**',
      'node_modules/**',
      'shells/mobile/android/**',
      'shells/.build/**',
      'shells/desktop/build/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: [
      'server/**',
      'shells/**',
      'scripts/**',
      'eslint/**',
      'tests/**',
      '*.js',
      '*.ts',
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['ui/**'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: STYLED_WEB,
    plugins: { 'better-tailwindcss': tailwind },
    settings: {
      'better-tailwindcss': {
        entryPoint: './ui/src/index.css',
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
              name: '^(?:.*CLASSES|.*_CLASS|.*_TONE|.*ClassName|.*Classes|QUESTION_HEADLINE|QUESTION_SOURCE|VARIANTS|SIZES|ROWS|BADGE_COLORS|DATE_EDITOR|SETTING_STACK|appearance|tone|border|selection|layout|fill|button|color|vertical|variant|tones|wrapping|size|position|classes|className)$',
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
          'object-params': objectParams,
          'item-newline': itemNewline,
          'native-ui': nativeUi,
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
        { patterns: [ICON_IMPORT] },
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
    files: ['ui/**/*.tsx'],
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
      'server/**',
      'ui/src/**',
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
    files: HOT_PATH,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        ...HOT_PATH_RESTRICTIONS,
      ],
    },
  },
  {
    files: STYLED_WEB,
    ignores: [RUNTIME_STYLE],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...IMPORT_RESTRICTIONS,
        ...STYLE_RESTRICTIONS,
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
    files: ['ui/**'],
    ignores: [CLIPBOARD],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'navigator',
          property: 'clipboard',
          message: `Copy with CopyButton from #web-shared/ui/copy-button.tsx, which shows the check mark or the failure; anything else writes through writeClipboard in ${CLIPBOARD}.`,
        },
      ],
    },
  },
  {
    files: STYLED_WEB,
    rules: {
      'no-alert': 'error',
      'othrys/native-ui': 'error',
    },
  },
)
