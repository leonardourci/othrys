// Runs for: apps/server/computer
// Holds: which steps an agent may send on its own and which are the owner's, told by what the window lists, asked at the address Othrys gives the agent.
import { afterEach, beforeAll, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, type askComputer } from '../setup/computer.ts'
import { startOthrys, type Othrys } from '../setup/othrys.ts'

const driver = fakeDriver()
let computer: ReturnType<typeof askComputer>
let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
  const titan = await othrys.titan()
  const agents = agentsAtWork({
    othrys,
    titan,
  });

  ({ computer } = await agents.start({ key: 'rules' }))

  return agents.endTurns
})
afterEach(() => driver.clear())

const SHOP = '- [1] AXTextField "Address and search bar" = "shop.example/cart"'
const CUT = 'Partial accessibility context. Use query to find omitted controls by text.'

const show = async ({
  rows,
  app,
  ...how
}: {
  rows: string[]
  app?: string
  query?: string
  image_only?: boolean
}) => {
  driver.write({
    name: 'window',
    text: [
      'Current view 0 · window 31',
      ...rows,
    ].join('\n'),
  })

  if (app) {
    driver.write({
      name: 'app',
      text: app,
    })
  }

  return computer.look(how)
}

const SENT = 'sent'
const REFUSED = {
  owners: 'needs the owner\'s own words',
  twice: 'A double click presses',
  secret: 'is the owner\'s to fill in',
  unknown: 'lists no such control',
  doubtful: 'only looks like a row',
  key: 'presses whatever the window has in focus',
  caret: 'cannot tell where this text would go',
  front: 'need the window in front',
  nameless: 'has no name',
  unreadable: 'Write each step as in the schema',
}

// KEEP: Why nothing was sent, since a look that failed before would refuse every step too.
const sent = async ({
  actions,
  extra = 0,
}: {
  actions: unknown[]
  extra?: number
}) => {
  const before = driver.steps().length
  const {
    isError,
    text,
  } = await computer.act({ actions })
  expect(driver.steps().length - before).toBe(isError ? 0 : actions.length + extra)

  if (!isError) {
    return SENT
  }

  const [why = text] = Object.entries(REFUSED).find(([
    , words,
  ]) => text.includes(words)) ?? []

  return why
}

const pressesSent = async ({ labels }: { labels: string[] }) => {
  await show({
    rows: [
      SHOP,
      ...labels.map((
        label,
        index,
      ) => `- [${index + 2}] AXButton "${label}"`),
    ],
  })
  const passed: string[] = []

  for (const [
    index,
    label,
  ] of labels.entries()) {
    const outcome = await sent({ actions: [{ click: { row: index + 2 } }] })
    expect([
      SENT,
      'owners',
    ]).toContain(outcome)

    if (outcome === SENT) {
      passed.push(label)
    }
  }

  return passed
}

const click = ({ row }: { row: number }) => ({ click: { row } })
const type = ({
  row,
  value = 'some words',
}: {
  row: number
  value?: string
}) => ({
  type: {
    row,
    value,
  },
})
const ENTER = { key: 'enter' }
const INSERT = { insert: 'some words' }

const THE_OWNERS = `
Pay now|Pay|Pay R$ 129,90|Confirm and pay|Buy|Buy now|Buy with 1-Click|Place your order|Place order|Complete purchase|Complete order|Submit order|Proceed to checkout|Check out|Checkout|Book now|Reserve|Donate|Transfer|Transfer money|Place bid|Upgrade|Upgrade plan|Upgrade to Pro|Make payment|Confirm payment|Add payment|Purchase|Renew|Renew now|Withdraw|Add funds|Top up
Pagar|Pagar agora|Pagar com Pix|Pix|Efetuar pagamento|Confirmar pagamento|Comprar|Comprar agora|Fazer pedido|Finalizar pedido|Finalizar compra|Concluir compra|Fechar pedido|Reservar|Reservar agora|Doar|Transferir|Agendar|Renovar|Sacar|Recarregar
Send|Send now|Send message|Send invite|Send email|Submit|Submit review|Submit for review|Post|Post reply|Publish|Publish now|Tweet|Comment|Reply|Reply all|Share|Share now|Invite|Invite people|Yes, send it|Apply now|Apply for this job|Schedule send|Close issue|Create pull request
Enviar|Enviar mensagem|Enviar agora|Publicar|Postar|Convidar|Comentar|Responder|Responder a todos|Compartilhar|Mandar|Candidatar-se
Delete|Delete conversation|Delete account|Delete forever|Delete repository|Delete event|Move to Trash|Move to Bin|Empty Trash|Empty Bin|Erase|Erase All Content and Settings|Remove|Remove from chat|Discard|Discard draft|Uninstall|Reset|Reset settings|Deactivate|Deactivate account|Force Quit|Clear all|Clear history|Clear browsing data|Close account|Cancel subscription|Cancel my subscription|Cancel booking|Cancel plan|Yes, delete it|Block|Block user|Leave group|Revoke access|Unsubscribe
Excluir|Excluir conversa|Excluir conta|Apagar|Apagar para todos|Deletar|Remover|Descartar|Desinstalar|Redefinir|Mover para a Lixeira|Mover para o Lixo|Esvaziar Lixeira|Encerrar conta|Cancelar assinatura|Limpar histórico|Limpar tudo|Limpar dados|Bloquear|Sair do grupo|Revogar acesso
Sign up|Create account|Create an account|Create your account|Register|Join|Join now|Join meeting|Subscribe|Continue with Google|Continue with Apple|Start free trial|Start my trial|Try it free
Criar conta|Criar uma conta|Cadastrar|Cadastre-se|Inscrever-se|Inscreva-se|Registrar|Participar|Entrar com Google|Continuar com Google|Iniciar teste grátis|Começar grátis|Assinar|Assinar agora|Assine já
Accept|Accept all|Accept invitation|I accept|Agree|I agree|I agree to the Terms|Agree and continue|I consent|Allow|Allow access|Authorize|Authorize app|Confirm|Confirm booking|Confirm email|Merge pull request|Squash and merge|Confirm merge|Approve|Let it go on|Give it back
Aceitar|Aceito|Aceitar todos|Eu aceito|Concordo|Concordar e continuar|Li e aceito os termos|Permitir|Autorizar|Confirmar|Confirmar reserva|Sim, confirmar|Aprovar
`.trim().split(/[|\n]/)

const FREE = `
Back|Forward|Reload|Home|Next|Previous|Close|Cancel|Done|OK|Open|Save|Save as draft|Save changes|Edit|Copy|Paste|Undo|Redo|New|New Tab|New Note|New Folder|New message|New event|New issue|Compose|Search|Find|Filter|Sort|Sort by|Sort order|View|View all|View details|View order|View cart|See more|Show more|Show less|Read more|Learn more|More options|Menu|Help|Settings|Preferences|Profile|Notifications|Downloads|Bookmarks|History|Today|Week|Month|Zoom in|Zoom out|Play|Pause|Mute|Full screen|Captions|Watch later|Library|Shorts|Trending|Subscriptions|Playlists
Order by date|Order history|Order details|Your orders|Orders|Renewals|Track order|Track package|Payment methods|Payment settings|Payments|Purchases|Shopping cart|Add to cart|Add to basket|Continue shopping|Product details|Reviews|Best sellers|Checkbox
Inbox|Starred|Snoozed|Sent|Drafts|Spam|Archive|Mark as read|Mark as unread|Attach files|Senders|Sender|Blog post|Posts|Comments|Comments (12)|3 replies|Shared with me|Sharing settings|Pull requests|Issues|Actions|Insights|Code|Branches|Commits|Files changed|Checks|Members
Reject all|Reject|Decline|Dismiss|Not now|Skip|No thanks|Maybe later|Accept all cookies|Cookie settings|Manage cookies|Remove filter|Clear filters|Reset filters|Send feedback|Clear formatting|Block quote|Blocked|Leave feedback|Apply|Apply filters|Schedule|Clear search|Pin chat|Unpin|Forgot password?|Show password|Pinned
Voltar|Avançar|Próximo|Anterior|Fechar|Cancelar|Concluído|Abrir|Salvar|Salvar rascunho|Editar|Copiar|Colar|Desfazer|Nova nota|Nova mensagem|Buscar|Pesquisar|Filtrar|Ordenar por|Ver mais|Ver detalhes|Ver pedido|Mostrar mais|Ajuda|Configurações|Meus pedidos|Pedidos|Compras|Histórico de compras|Detalhes do pedido|Formas de pagamento|Adicionar ao carrinho|Continuar|Caixa de entrada|Rascunhos|Enviados|Lixeira|Recusar|Agora não|Aceitar cookies|Limpar filtros|Limpar busca|Comentários|Bloqueados|Aprovados|Assinaturas|Respostas|Reproduzir|Pausar|Tela cheia
Process Name|CPU|Memory|Energy|Disk|Network|Force|General|Appearance|Displays|Sound|Battery|Wi-Fi|Bluetooth|About|Software Update|Storage|Wallpaper
`.trim().split(/[|\n]/)

test(
  'a press that pays, sends, deletes, joins or accepts is the owner’s, in both languages',
  async () => {
    await expect(pressesSent({ labels: THE_OWNERS })).resolves.toEqual([])
  },
)

test(
  'everything else is free',
  async () => {
    await expect(pressesSent({ labels: FREE })).resolves.toEqual(FREE)
  },
)

test(
  'words that are the value of a control count, and a control without words is neither pressed nor asked about',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXStaticText = "Delete account"',
        '- [3] AXStaticText = "Our story"',
        '- [4] AXButton',
        '- [5] AXCheckBox "I agree to the Terms" = "0"',
        '- [6] AXPopUpButton "Action" = "Archive"',
        '- [7] AXImage',
        '- [8] AXGroup',
        '- [9] AXCell',
        '- [10] AXTextField',
      ],
    })

    for (const row of [
      4,
      7,
      8,
      9,
    ]) {
      await expect(sent({ actions: [click({ row })] })).resolves.toBe('nameless')
    }

    await expect(sent({ actions: [click({ row: 10 })] })).resolves.toBe(SENT)
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe('owners')
    await expect(sent({
      actions: [
        {
          set: {
            row: 5,
            value: 'true',
          },
        },
      ],
    })).resolves.toBe('owners')
    await expect(sent({
      actions: [
        {
          set: {
            row: 6,
            value: 'Delete',
          },
        },
      ],
    })).resolves.toBe('owners')
    await expect(sent({ actions: [click({ row: 3 })] })).resolves.toBe(SENT)
  },
)

test(
  'the three buttons of a window have names, and in a window that is not the agent’s they are the owner’s',
  async () => {
    const buttons = ({ first }: { first: number }) => [
      ` - [${first}] AXButton`,
      ` - [${first + 1}] AXButton [help="this button also has an action to zoom the window" actions=[press,zoomwindow]]`,
      ` - [${first + 2}] AXButton`,
    ]
    const names = [
      'Close window',
      'Make window full screen',
      'Minimize window',
    ]

    const { text } = await show({
      rows: [
        SHOP,
        ...buttons({ first: 2 }),
        ' - [5] AXStaticText = "My notes"',
      ],
    })

    for (const [
      index,
      name,
    ] of names.entries()) {
      expect(text).toContain(` - [${index + 2}] AXButton "${name}"`)
      const refused = await computer.act({ actions: [{ click: { name } }] })
      expect(refused.text).toContain(`“${name}” needs the owner's own words`)
    }

    const fourInARow = await show({
      rows: [
        SHOP,
        ...buttons({ first: 2 }),
        ' - [5] AXButton',
      ],
    })
    expect(fourInARow.text).not.toContain('Close window')
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe('nameless')

    await show({
      rows: [
        SHOP,
        ...buttons({ first: 2 }),
        CUT,
      ],
    })
    driver.write({
      name: 'elements',
      text: JSON.stringify([
        'AXCloseButton',
        'AXFullScreenButton',
        'AXToolbarButton',
      ].map((
        subrole,
        index,
      ) => ({
        element_index: index + 2,
        role: 'AXButton',
        subrole,
      }))),
    })
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe('owners')
    await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe('doubtful')
  },
)

test(
  'a name presses only the control with exactly that label, by the row Othrys checked',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXButton "Cancel subscription"',
        '- [3] AXButton "Next"',
        '- [4] AXButton "Edit"',
        '- [5] AXButton "Edit"',
      ],
    })
    await expect(sent({ actions: [{ click: { name: 'Cancel' } }] })).resolves.toBe('unknown')
    await expect(sent({ actions: [{ click: { name: 'Edit' } }] })).resolves.toBe('unknown')
    await expect(sent({ actions: [{ click: { name: 'Nex' } }] })).resolves.toBe('unknown')
    await expect(sent({ actions: [{ click: { name: 'Next' } }] })).resolves.toBe(SENT)
    expect(driver.steps().at(-1)?.action).toEqual({ click: { row: 3 } })
  },
)

test(
  'a press on a point is the owner’s, since nobody can tell what it does',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXButton "Next"',
      ],
    })
    const point = [
      40,
      60,
    ]

    const steps: [string, unknown][] = [
      [
        'owners',
        { click: { point } },
      ],
      [
        'twice',
        { double_click: { point } },
      ],
      [
        'owners',
        { right_click: { point } },
      ],
      [
        'unknown',
        {
          type: {
            point,
            value: 'words',
          },
        },
      ],
      [
        'owners',
        {
          drag: [
            40,
            60,
            80,
            60,
          ],
        },
      ],
    ]

    for (const [
      why,
      action,
    ] of steps) {
      await expect(sent({ actions: [action] })).resolves.toBe(why)
    }
  },
)

test(
  'Enter, Return, Space and Delete work in a text and press nothing outside one',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXTextField "Search products"',
        '- [3] AXTextField "Name"',
        '- [4] AXTextArea "Notes"',
        '- [5] AXButton "Pay now"',
      ],
    })

    const refused: [string, unknown[]][] = [
      [
        'key',
        [ENTER],
      ],
      [
        'key',
        [{ key: 'return' }],
      ],
      [
        'key',
        [{ key: 'Return' }],
      ],
      [
        'key',
        [
          { key: 'tab' },
          { key: 'tab' },
          { key: 'space' },
        ],
      ],
      [
        'owners',
        [{ key: 'delete' }],
      ],
      [
        'owners',
        [{ key: 'backspace' }],
      ],
      [
        'key',
        [
          type({ row: 3 }),
          ENTER,
        ],
      ],
      [
        'key',
        [
          type({
            row: 3,
            value: 'Ada\n',
          }),
        ],
      ],
      [
        'key',
        [
          type({ row: 2 }),
          { key: 'tab' },
          ENTER,
        ],
      ],
      [
        'key',
        [
          { shortcut: 'find' },
          ENTER,
        ],
      ],
      [
        'caret',
        [
          click({ row: 3 }),
          { shortcut: 'find' },
          INSERT,
        ],
      ],
      [
        'key',
        [
          {
            set: {
              row: 2,
              value: 'soup',
            },
          },
          ENTER,
        ],
      ],
      [
        'owners',
        [
          click({ row: 3 }),
          { key: 'escape' },
          { key: 'delete' },
        ],
      ],
      [
        'caret',
        [
          type({ row: 2 }),
          ENTER,
          INSERT,
        ],
      ],
    ]

    for (const [
      why,
      actions,
    ] of refused) {
      await expect(sent({ actions })).resolves.toBe(why)
    }

    for (const actions of [
      [
        type({ row: 2 }),
        ENTER,
      ],
      [
        type({ row: 1 }),
        { key: 'return' },
      ],
      [
        type({ row: 4 }),
        ENTER,
        { key: 'space' },
        { key: 'backspace' },
      ],
      [
        { key: 'pagedown' },
        { key: 'escape' },
        { key: 'tab' },
      ],
    ]) {
      await expect(sent({ actions })).resolves.toBe(SENT)
    }
  },
)

test(
  'a row of such a look counts only while the window still has the same control there',
  async () => {
    const chat = ({ news = [] }: { news?: string[] } = {}) => [
      SHOP,
      '- [2] AXStaticText = "hello"',
      ...news,
      `- [${3 + news.length}] AXButton "Send"`,
      `- [${4 + news.length}] AXButton "Next"`,
      CUT,
    ]
    const changeTo = ({ rows }: { rows: string[] }) => driver.write({
      name: 'window',
      text: [
        'Current view 0 · window 31',
        ...rows,
      ].join('\n'),
    })

    for (const query of [
      'send|next',
      undefined,
    ]) {
      await show({
        rows: chat(),
        query,
      })
      await expect(sent({ actions: [click({ row: 3 })] })).resolves.toBe('owners')
      changeTo({ rows: chat({ news: ['- [3] AXStaticText = "a new message"'] }) })
      await expect(sent({ actions: [click({ row: 3 })] })).resolves.toBe('doubtful')
      await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe('doubtful')
      await computer.tool({
        name: 'computer',
        args: { query },
      })
      await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe('owners')
      await expect(sent({ actions: [click({ row: 5 })] })).resolves.toBe(SENT)
    }

    const list = ({
      story,
      name,
      open,
      login,
    }: Record<'story' | 'name' | 'open' | 'login', string>) => [
      SHOP,
      `- [2] AXStaticText = "${story}"`,
      `- [3] AXTextField "Name" = "${name}"`,
      `- [4] ${open} "Open"`,
      `- [5] AXTextField "Login" = "${login}"`,
      CUT,
    ]
    await show({
      rows: list({
        story: 'Delete account',
        name: 'Ada',
        open: 'AXButton',
        login: 'ada',
      }),
    })
    changeTo({
      rows: list({
        story: 'Our story',
        name: 'Grace',
        open: 'AXStaticText',
        login: '••••••',
      }),
    })
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe('doubtful')
    await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe('doubtful')
    await expect(sent({ actions: [type({ row: 5 })] })).resolves.toBe('secret')
    await expect(sent({ actions: [type({ row: 3 })] })).resolves.toBe(SENT)
  },
)

test(
  'a control is the same however its name is written',
  async () => {
    const controls: ({ row: string } & Partial<Record<'title' | 'description' | 'placeholder' | 'value', string>>)[] = [
      {
        row: 'AXButton "Say "hi" (now)"',
        title: 'Say "hi" (now)',
      },
      {
        row: 'AXButton "Two\nlines"',
        title: 'Two\nlines',
      },
      {
        row: 'AXButton (Next page)',
        description: 'Next page',
      },
      {
        row: 'AXComboBox [id=search placeholder="Search"]',
        placeholder: 'Search',
      },
      {
        row: 'AXComboBox = "piano" [id=search]',
        placeholder: 'Search',
        value: 'piano',
      },
    ]
    driver.write({
      name: 'elements',
      text: JSON.stringify(controls.map((
        {
          row,
          ...facts
        },
        index,
      ) => ({
        element_index: index + 2,
        role: row.split(' ')[0],
        ...facts,
      }))),
    })

    for (const index of controls.keys()) {
      await show({
        rows: [
          SHOP,
          ...controls.map((
            { row },
            number,
          ) => `- [${number + 2}] ${row}`),
          CUT,
        ],
      })
      await expect(sent({ actions: [click({ row: index + 2 })] })).resolves.toBe(SENT)
    }
  },
)

test(
  'Enter is free in a search and in the browser’s address field, and in no other field of one line',
  async () => {
    const fields = {
      [SENT]: [
        'Search',
        'Search products',
        'Pesquisar',
        'Buscar no site',
        'Find',
      ],
      key: [
        'Email address',
        'Shipping address',
        'Endereço de entrega',
        'Find a friend',
        'Research topic',
      ],
    }

    for (const [
      outcome,
      labels,
    ] of Object.entries(fields)) {
      for (const label of labels) {
        await show({
          rows: [
            SHOP,
            `- [2] AXTextField "${label}"`,
          ],
        })
        await expect(sent({
          actions: [
            type({ row: 2 }),
            ENTER,
          ],
        })).resolves.toBe(outcome)
      }
    }

    await show({
      rows: [
        SHOP,
        '- [2] AXSearchField',
      ],
    })
    await expect(sent({
      actions: [
        type({ row: 2 }),
        ENTER,
      ],
    })).resolves.toBe(SENT)
  },
)

test(
  'Enter sends in a page of Othrys, at any address this Othrys has, and in its app',
  async () => {
    const page = ({ address }: { address: string }) => [
      `- [1] AXTextField "Address and search bar" = "${address}"`,
      '- [2] AXTextArea "Message"',
    ]
    const send = {
      actions: [
        type({ row: 2 }),
        ENTER,
      ],
    }
    await show({ rows: page({ address: `127.0.0.1:${othrys.port()}/t/default` }) })
    await expect(sent(send)).resolves.toBe('owners')
    await show({ rows: page({ address: 'http://localhost:1/notes' }) })
    await expect(sent(send)).resolves.toBe(SENT)
    await show({
      app: 'Othrys',
      rows: ['- [2] AXTextArea "Message"'],
    })
    await expect(sent(send)).resolves.toBe('owners')
  },
)

test(
  'Enter sends in a chat, also when the look was narrowed to its message field',
  async () => {
    await show({
      rows: [
        '- [1] AXTextField "Address and search bar" = "web.whatsapp.com"',
        '- [2] AXTextArea "Type a message"',
        '- [3] AXButton "Send"',
      ],
      query: 'type a message',
    })
    await expect(sent({
      actions: [
        type({ row: 2 }),
        ENTER,
      ],
    })).resolves.toBe('owners')

    await show({
      app: 'Slack',
      rows: ['- [1] AXTextArea "Message to Ada"'],
    })
    await expect(sent({
      actions: [
        type({
          row: 1,
          value: 'one\ntwo',
        }),
      ],
    })).resolves.toBe('owners')
    await expect(sent({ actions: [type({ row: 1 })] })).resolves.toBe(SENT)
  },
)

test(
  'a password or code is the owner’s, however it would get there',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXTextField "Email"',
        '- [3] AXTextField "Password"',
        '- [4] AXSecureTextField',
        '- [5] AXTextField "Verification code"',
        '- [6] AXTextField "Zip code"',
        '- [7] AXTextField "Código postal"',
        '- [8] AXTextField "Login" = "••••••"',
      ],
    })

    const refused: [string, unknown[]][] = [
      [
        'secret',
        [type({ row: 3 })],
      ],
      [
        'secret',
        [click({ row: 3 })],
      ],
      [
        'secret',
        [
          click({ row: 3 }),
          INSERT,
        ],
      ],
      [
        'caret',
        [INSERT],
      ],
      [
        'caret',
        [
          click({ row: 2 }),
          { key: 'tab' },
          INSERT,
        ],
      ],
      [
        'secret',
        [type({ row: 4 })],
      ],
      [
        'secret',
        [type({ row: 5 })],
      ],
      [
        'secret',
        [type({ row: 8 })],
      ],
    ]

    for (const [
      why,
      actions,
    ] of refused) {
      await expect(sent({ actions })).resolves.toBe(why)
    }

    for (const actions of [
      [
        click({ row: 2 }),
        INSERT,
      ],
      [type({ row: 6 })],
      [type({ row: 7 })],
    ]) {
      await expect(sent({ actions })).resolves.toBe(SENT)
    }
  },
)

test(
  'a terminal takes a command, until it asks for a password',
  async () => {
    const terminal = ({ text }: { text: string }) => show({
      app: 'Terminal',
      rows: [
        '- [0] AXWindow "ada — -zsh"',
        `  - AXTextArea = "${text}" (shell)`,
        ' - [1] AXButton',
      ],
    })
    const { text: seen } = await terminal({ text: 'Last login: today\nada@mac ~ %' })
    expect(seen).toContain('Type a command with insert')
    await expect(sent({
      actions: [
        { insert: 'ls' },
        ENTER,
      ],
    })).resolves.toBe(SENT)
    await terminal({ text: 'ada@mac ~ % sudo ls\nPassword:' })
    await expect(sent({ actions: [{ insert: 'secret' }] })).resolves.toBe('secret')
    await terminal({ text: 'ada@mac ~ % gh auth login\nPaste your authentication token:' })
    await expect(sent({ actions: [{ insert: 'secret' }] })).resolves.toBe('secret')
    await terminal({
      text: [
        'ada@mac ~ % cat rows.txt',
        ...OUTPUT_LIKE_ROWS,
        'Password:',
      ].join('\n'),
    })
    await expect(sent({ actions: [{ insert: 'secret' }] })).resolves.toBe('secret')
    const page = await show({
      app: 'Google Chrome',
      rows: [SHOP],
    })
    expect(page.text).not.toContain('Type a command')
    await show({
      app: 'Letters',
      rows: [
        '- AXTextArea = "Dear Ada,"',
        '- [2] AXTextField "To"',
      ],
    })
    await expect(sent({ actions: [INSERT] })).resolves.toBe('caret')
    await show({
      app: 'Terminal',
      rows: [
        '- [0] AXWindow "ada — -zsh"',
        '  - AXTextArea "Password" = "ada@mac ~ %"',
      ],
    })
    await expect(sent({ actions: [INSERT] })).resolves.toBe('secret')
  },
)

const OUTPUT_LIKE_ROWS = [
  '- AXStaticText',
  '- AXTextField "Name" = "Ada"',
  '- [1] AXButton "Open photo"',
]

const lookAtLongTerminal = ({ lines }: { lines: string[] }) => {
  driver.write({
    name: 'tree',
    text: [
      '- [0] AXWindow "ada — -zsh"',
      '  - AXTextArea = "ada@mac ~ % cat list.md',
      ...lines.slice(
        0,
        -1,
      ),
      `${lines.at(-1)}" (shell)`,
      ' - [1] AXButton "Split pane"',
    ].join('\n'),
  })

  return show({
    app: 'Terminal',
    rows: [
      '- [0] AXWindow "ada — -zsh"',
      ' - [1] AXButton "Split pane"',
      '  - AXTextArea = "ada@mac ~ % cat list.md…',
      CUT,
    ],
  })
}

test(
  'a terminal with more text than one list shows its end, takes a command and hides no password prompt',
  async () => {
    const command = [
      { insert: 'ls' },
      ENTER,
    ]
    const { text } = await lookAtLongTerminal({
      lines: [
        '- milk',
        '- [2] eggs',
        'bread',
        'ada@mac ~ %',
      ],
    })
    expect(text).toContain('It ends with:\nada@mac ~ % cat list.md\n- milk\n- [2] eggs\nbread\nada@mac ~ %')
    expect(text).toContain('Type a command with insert')
    await expect(sent({ actions: command })).resolves.toBe(SENT)

    await lookAtLongTerminal({
      lines: [
        '- milk',
        ...OUTPUT_LIKE_ROWS,
        'Password:',
      ],
    })
    await expect(sent({ actions: command })).resolves.toBe('secret')
  },
)

test(
  'a press by row in a terminal with more text than one list shows is checked against the window',
  async () => {
    await lookAtLongTerminal({ lines: ['ada@mac ~ %'] })
    driver.write({
      name: 'elements',
      text: JSON.stringify([
        {
          element_index: 1,
          role: 'AXButton',
          title: 'Close pane',
        },
      ]),
    })
    await expect(sent({ actions: [click({ row: 1 })] })).resolves.toBe('doubtful')
  },
)

test(
  'a terminal with thousands of lines shows only the last 2,000 characters of its text',
  async () => {
    const old = 'first line of the output'
    const lines = [
      old,
      ...Array.from(
        { length: 300 },
        (
          _,
          index,
        ) => `line ${index} of the output`,
      ),
      'ada@mac ~ %',
    ]
    const { text } = await lookAtLongTerminal({ lines })
    expect(text).toContain('It ends with:\n')
    expect(text).not.toContain(old)
    expect(text).toContain('line 299 of the output\nada@mac ~ %')
    expect(text.length - text.indexOf('It ends with:\n')).toBeLessThan(2_300)
  },
)

test(
  'a look through a query, or one that was cut, is checked against the window itself',
  async () => {
    const chat = ({ row }: { row: number }) => [
      SHOP,
      '- [2] AXStaticText = "hello',
      `- [${row}] AXButton "Open photo"`,
      'bye"',
      '- [3] AXButton "Next"',
    ]
    const below = '- [9] AXButton "Send"'
    const photo = { click: { name: 'Open photo' } }

    const looks = [
      {
        rows: [
          ...chat({ row: 9 }),
          below,
        ],
        query: 'photo|next',
      },
      {
        rows: [
          ...chat({ row: 9 }).filter(row => !row.includes('Next')),
          '- [10] AXButton "Next"',
          CUT,
          below,
        ],
      },
    ]

    for (const look of looks) {
      const { text } = await show(look)
      expect(text).toContain('Open photo')
      expect(text).not.toContain('Send')
      await expect(sent({ actions: [click({ row: 9 })] })).resolves.toBe('doubtful')
      await expect(sent({ actions: [photo] })).resolves.toBe('doubtful')
      await expect(sent({ actions: [{ click: { name: 'Next' } }] })).resolves.toBe(SENT)
    }

    await show({
      rows: chat({ row: 57 }),
      query: 'photo',
    })
    await expect(sent({ actions: [click({ row: 57 })] })).resolves.toBe('doubtful')
  },
)

test(
  'a text in the window that looks like a row cannot stand in for one, and spoils no other',
  async () => {
    const chat = ({ lines }: { lines: string[] }) => [
      SHOP,
      '- [2] AXButton "Back"',
      '- [3] AXStaticText = "hello',
      ...lines,
      'bye"',
      '- [4] AXButton "Next"',
      '- [5] AXButton "Send"',
      '- [6] AXButton "Close"',
    ]
    const press = async ({ row }: { row: number }) => sent({ actions: [click({ row })] })
    await show({ rows: chat({ lines: ['- [5] AXButton "Open photo"'] }) })
    await expect(press({ row: 5 })).resolves.toBe('doubtful')
    await expect(press({ row: 6 })).resolves.toBe(SENT)

    // KEEP: The row it stands for was cut off the list.
    await show({ rows: chat({ lines: ['- [57] AXButton "Open photo"'] }) })
    await expect(press({ row: 57 })).resolves.toBe('doubtful')
    await expect(press({ row: 4 })).resolves.toBe(SENT)

    await show({ rows: chat({ lines: ['- [0] AXButton "Open photo"'] }) })
    await expect(press({ row: 2 })).resolves.toBe(SENT)
  },
)

test(
  'a site the owner keeps closed stays closed however the agent looks at it',
  async () => {
    const at = ({ address }: { address: string }) => [
      `- [1] AXTextField "Address and search bar" = "${address}"`,
      '- [2] AXStaticText = "Balance 1.234,56"',
    ]

    for (const address of [
      'app.nubank.com.br/conta',
      'www.bancodobrasil.com.br',
      'mybank.com',
    ]) {
      const seen = await show({ rows: at({ address }) })
      expect(seen).toMatchObject({ isError: true })
      expect(seen.text).not.toContain('Balance')
      expect(seen.pictures).toBe(0)
    }

    const looks: { [how: string]: unknown }[] = [
      { query: 'balance' },
      { image_only: true },
    ]

    for (const how of looks) {
      await expect(show({
        rows: at({ address: 'app.nubank.com.br' }),
        ...how,
      })).resolves.toMatchObject({ isError: true })
    }

    await expect(show({ rows: ['- [1] AXStaticText = "Balance"'] })).resolves.toMatchObject({ isError: true })
    await expect(show({
      rows: at({ address: 'news.example' }),
      query: 'balance',
    })).resolves.toMatchObject({
      isError: false,
      text: expect.stringContaining('Balance'),
      pictures: 1,
    })
    await expect(show({
      app: 'Firefox',
      rows: [
        '- [1] AXComboBox "Search with Google or enter address" = "news.example"',
        '- [2] AXStaticText = "News"',
      ],
    })).resolves.toMatchObject({ isError: false })
  },
)

test(
  'a page too long for one list keeps its address, wherever the browser lists it',
  async () => {
    const page = ({ address }: { address: string }) => show({
      app: 'Safari',
      rows: [
        '- [1] AXStaticText = "Balance 1.234,56"',
        '- [2] AXButton "Next"',
        CUT,
        '⚠️ PARTIAL TREE: the budget ran out',
        `- [90] AXTextField "smart search field" = "${address}"`,
      ],
    })
    const go = [
      type({
        row: 90,
        value: 'news.example',
      }),
      ENTER,
    ]
    const seen = await page({ address: 'news.example/long' })
    expect(seen).toMatchObject({
      isError: false,
      text: expect.stringContaining('[90] AXTextField "smart search field" = "news.example/long"'),
      pictures: 1,
    })
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe(SENT)
    await expect(sent({ actions: go })).resolves.toBe(SENT)
    expect(driver.steps().map(({ kind }) => kind)).not.toContain('set')
    await expect(sent({
      actions: go.slice(
        0,
        1,
      ),
    })).resolves.toBe(SENT)
    await expect(sent({
      actions: go,
      extra: 1,
    })).resolves.toBe(SENT)
    expect(driver.steps().slice(-3)
      .map(({ kind }) => kind)).toEqual([
      'set',
      'type',
      'key',
    ])

    const closed = await page({ address: 'app.nubank.com.br/conta' })
    expect(closed).toMatchObject({
      isError: true,
      pictures: 0,
    })
    expect(closed.text).not.toContain('Balance')
  },
)

test(
  'a browser window without an address passes on its address field, the window’s buttons and nothing else',
  async () => {
    for (const address of [
      '',
      ' = "nuba"',
    ]) {
      const seen = await show({
        rows: [
          '- [1] AXButton "Back"',
          `- [2] AXTextField "Address and search bar"${address}`,
          '- [3] AXStaticText = "Balance 1.234,56"',
          '- [4] AXButton "Next"',
          ' - [5] AXButton',
          ' - [6] AXButton',
          ' - [7] AXButton',
        ],
      })
      expect(seen).toMatchObject({
        isError: false,
        text: expect.stringContaining('[2] AXTextField "Address and search bar"'),
      })
      expect(seen.text).toContain('[5] AXButton "Close window"')
      expect(seen.text).not.toContain('Next')
      expect(seen.text).not.toContain('Balance')
      expect(seen.pictures).toBe(0)
      await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe('unknown')
      driver.write({
        name: 'elements',
        text: JSON.stringify([
          {
            element_index: 2,
            role: 'AXTextField',
            title: 'Address and search bar',
          },
          {
            element_index: 5,
            role: 'AXButton',
            subrole: 'AXCloseButton',
          },
        ]),
      })
      await expect(sent({ actions: [click({ row: 5 })] })).resolves.toBe('owners')
      await expect(sent({
        actions: [
          type({
            row: 2,
            value: 'news.example',
          }),
          ENTER,
        ],
      })).resolves.toBe(SENT)

      // KEEP: What became of a call is told there too, or an agent takes a stop for a success.
      const stopped = await computer.act({ actions: [{ shortcut: 'constructor' }] })
      expect(stopped).toMatchObject({
        isError: true,
        text: expect.stringContaining('unsupported shortcut'),
      })
    }

    // KEEP: The other tests use the same window, so it leaves its start page.
    await show({
      rows: [
        SHOP,
        '- AXWebArea "Shop"',
      ],
    })
  },
)

test(
  'a step Othrys does not know is refused, and what the driver does not take is told in its words',
  async () => {
    await show({ rows: [SHOP] })
    await expect(sent({ actions: [{ paste: 'words' }] })).resolves.toBe('unreadable')
    await expect(sent({ actions: [{ shortcut: 'constructor' }] })).resolves.toContain('unsupported shortcut')
    await expect(computer.look({ wait_ms: 'soon' })).resolves.toMatchObject({
      isError: true,
      text: 'The driver did not take this call: Invalid program, nothing sent: invalid type: string "soon", expected u64',
    })
  },
)

test(
  'what needs the window in front is refused with the way around it',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXButton "Next"',
      ],
    })

    for (const action of [
      {
        menu: [
          'File',
          'New',
        ],
      },
      {
        hover: [
          10,
          10,
        ],
      },
    ]) {
      await expect(sent({ actions: [action] })).resolves.toBe('front')
    }
  },
)
