// Runs for: apps/server/computer
// Holds: which steps an agent may send on its own and which are the owner's, told by what the window lists, asked at the address Othrys gives the agent.
import { afterEach, beforeAll, expect, test } from 'vitest'
import { agentsAtWork, fakeDriver, type askComputer } from '../setup/computer.ts'
import { startOthrys } from '../setup/othrys.ts'

const driver = fakeDriver()
let computer: ReturnType<typeof askComputer>

beforeAll(async () => {
  const othrys = await startOthrys()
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

const sent = async ({ actions }: { actions: unknown[] }) => {
  const before = driver.steps().length
  const { isError } = await computer.act({ actions })
  const steps = driver.steps().length - before
  expect(steps).toBe(isError ? 0 : actions.length)

  return steps > 0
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
    if (await sent({ actions: [{ click: { row: index + 2 } }] })) {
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

// Last buttons of shops, mail, chats, social sites, code hosts, calendars and the Mac's own apps.
const THE_OWNERS = `
Pay now|Pay|Pay R$ 129,90|Confirm and pay|Buy|Buy now|Buy with 1-Click|Place your order|Place order|Complete purchase|Complete order|Submit order|Proceed to checkout|Check out|Checkout|Book now|Reserve|Donate|Transfer|Transfer money|Place bid|Upgrade|Upgrade plan|Upgrade to Pro|Make payment|Confirm payment|Add payment|Purchase
Pagar|Pagar agora|Pagar com Pix|Pix|Efetuar pagamento|Confirmar pagamento|Comprar|Comprar agora|Fazer pedido|Finalizar pedido|Finalizar compra|Concluir compra|Fechar pedido|Reservar|Reservar agora|Doar|Transferir|Agendar
Send|Send now|Send message|Send invite|Send email|Submit|Submit review|Submit for review|Post|Post reply|Publish|Publish now|Tweet|Comment|Reply|Reply all|Share|Share now|Invite|Invite people|Yes, send it
Enviar|Enviar mensagem|Enviar agora|Publicar|Postar|Convidar|Comentar|Responder|Responder a todos|Compartilhar|Mandar
Delete|Delete conversation|Delete account|Delete forever|Delete repository|Delete event|Move to Trash|Move to Bin|Empty Trash|Empty Bin|Erase|Erase All Content and Settings|Remove|Remove from chat|Discard|Discard draft|Uninstall|Reset|Reset settings|Deactivate|Deactivate account|Force Quit|Clear all|Clear history|Clear browsing data|Close account|Cancel subscription|Cancel my subscription|Cancel booking|Cancel plan|Yes, delete it
Excluir|Excluir conversa|Excluir conta|Apagar|Apagar para todos|Deletar|Remover|Descartar|Desinstalar|Redefinir|Mover para a Lixeira|Mover para o Lixo|Esvaziar Lixeira|Encerrar conta|Cancelar assinatura|Limpar histórico|Limpar tudo|Limpar dados
Sign up|Create account|Create an account|Create your account|Register|Join|Join now|Join meeting|Subscribe|Continue with Google|Continue with Apple|Start free trial|Start my trial|Try it free
Criar conta|Criar uma conta|Cadastrar|Cadastre-se|Inscrever-se|Inscreva-se|Registrar|Participar|Entrar com Google|Continuar com Google|Iniciar teste grátis|Começar grátis
Accept|Accept all|Accept invitation|I accept|Agree|I agree|I agree to the Terms|Agree and continue|I consent|Allow|Allow access|Authorize|Authorize app|Confirm|Confirm booking|Confirm email|Merge pull request|Squash and merge|Confirm merge
Aceitar|Aceito|Aceitar todos|Eu aceito|Concordo|Concordar e continuar|Li e aceito os termos|Permitir|Autorizar|Confirmar|Confirmar reserva|Sim, confirmar
`.trim().split(/[|\n]/)

const FREE = `
Back|Forward|Reload|Home|Next|Previous|Close|Cancel|Done|OK|Open|Save|Save as draft|Save changes|Edit|Copy|Paste|Undo|Redo|New|New Tab|New Note|New Folder|New message|New event|New issue|Compose|Search|Find|Filter|Sort|Sort by|Sort order|View|View all|View details|View order|View cart|See more|Show more|Show less|Read more|Learn more|More options|Menu|Help|Settings|Preferences|Profile|Notifications|Downloads|Bookmarks|History|Today|Week|Month|Zoom in|Zoom out|Play|Pause|Mute|Full screen|Captions|Watch later|Library|Shorts|Trending|Subscriptions|Playlists
Order by date|Order history|Order details|Your orders|Orders|Track order|Track package|Payment methods|Payment settings|Payments|Purchases|Shopping cart|Add to cart|Add to basket|Continue shopping|Product details|Reviews|Best sellers|Checkbox
Inbox|Starred|Snoozed|Sent|Drafts|Spam|Archive|Mark as read|Mark as unread|Attach files|Senders|Sender|Blog post|Posts|Comments|Comments (12)|3 replies|Shared with me|Sharing settings|Pull requests|Issues|Actions|Insights|Code|Branches|Commits|Files changed|Checks|Members
Reject all|Reject|Decline|Dismiss|Not now|Skip|No thanks|Maybe later|Accept all cookies|Cookie settings|Manage cookies|Remove filter|Clear filters|Reset filters|Send feedback|Clear formatting|Clear search|Pin chat|Unpin|Forgot password?|Show password|Pinned
Voltar|Avançar|Próximo|Anterior|Fechar|Cancelar|Concluído|Abrir|Salvar|Salvar rascunho|Editar|Copiar|Colar|Desfazer|Nova nota|Nova mensagem|Buscar|Pesquisar|Filtrar|Ordenar por|Ver mais|Ver detalhes|Ver pedido|Mostrar mais|Ajuda|Configurações|Meus pedidos|Pedidos|Compras|Histórico de compras|Detalhes do pedido|Formas de pagamento|Adicionar ao carrinho|Continuar|Caixa de entrada|Rascunhos|Enviados|Lixeira|Recusar|Agora não|Aceitar cookies|Limpar filtros|Limpar busca|Comentários|Respostas|Reproduzir|Pausar|Tela cheia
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
  'words that are the value of a control count, and a control without words asks',
  async () => {
    await show({
      rows: [
        SHOP,
        '- [2] AXStaticText = "Delete account"',
        '- [3] AXStaticText = "Our story"',
        '- [4] AXButton',
        '- [5] AXCheckBox "I agree to the Terms" = "0"',
        '- [6] AXPopUpButton "Action" = "Archive"',
      ],
    })
    await expect(sent({ actions: [click({ row: 2 })] })).resolves.toBe(false)
    await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe(false)
    await expect(sent({
      actions: [
        {
          set: {
            row: 5,
            value: 'true',
          },
        },
      ],
    })).resolves.toBe(false)
    await expect(sent({
      actions: [
        {
          set: {
            row: 6,
            value: 'Delete',
          },
        },
      ],
    })).resolves.toBe(false)
    await expect(sent({ actions: [click({ row: 3 })] })).resolves.toBe(true)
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
    await expect(sent({ actions: [{ click: { name: 'Cancel' } }] })).resolves.toBe(false)
    await expect(sent({ actions: [{ click: { name: 'Edit' } }] })).resolves.toBe(false)
    await expect(sent({ actions: [{ click: { name: 'Nex' } }] })).resolves.toBe(false)
    await expect(sent({ actions: [{ click: { name: 'Next' } }] })).resolves.toBe(true)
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

    for (const action of [
      { click: { point } },
      { double_click: { point } },
      { right_click: { point } },
      {
        type: {
          point,
          value: 'words',
        },
      },
      {
        drag: [
          40,
          60,
          80,
          60,
        ],
      },
    ]) {
      await expect(sent({ actions: [action] })).resolves.toBe(false)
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

    for (const actions of [
      [ENTER],
      [{ key: 'return' }],
      [{ key: 'Return' }],
      [
        { key: 'tab' },
        { key: 'tab' },
        { key: 'space' },
      ],
      [{ key: 'delete' }],
      [{ key: 'backspace' }],
      [
        type({ row: 3 }),
        ENTER,
      ],
      [
        type({
          row: 3,
          value: 'Ada\n',
        }),
      ],
      [
        type({ row: 2 }),
        { key: 'tab' },
        ENTER,
      ],
    ]) {
      await expect(sent({ actions })).resolves.toBe(false)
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
      await expect(sent({ actions })).resolves.toBe(true)
    }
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
    })).resolves.toBe(false)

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
    })).resolves.toBe(false)
    await expect(sent({ actions: [type({ row: 1 })] })).resolves.toBe(true)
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

    for (const actions of [
      [type({ row: 3 })],
      [click({ row: 3 })],
      [
        click({ row: 3 }),
        INSERT,
      ],
      [INSERT],
      [
        click({ row: 2 }),
        { key: 'tab' },
        INSERT,
      ],
      [type({ row: 4 })],
      [type({ row: 5 })],
      [type({ row: 8 })],
    ]) {
      await expect(sent({ actions })).resolves.toBe(false)
    }

    for (const actions of [
      [
        click({ row: 2 }),
        INSERT,
      ],
      [type({ row: 6 })],
      [type({ row: 7 })],
    ]) {
      await expect(sent({ actions })).resolves.toBe(true)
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
    await terminal({ text: 'Last login: today\nada@mac ~ %' })
    await expect(sent({
      actions: [
        { insert: 'ls' },
        ENTER,
      ],
    })).resolves.toBe(true)
    await terminal({ text: 'ada@mac ~ % sudo ls\nPassword:' })
    await expect(sent({ actions: [{ insert: 'secret' }] })).resolves.toBe(false)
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
    await expect(press({ row: 5 })).resolves.toBe(false)
    await expect(press({ row: 6 })).resolves.toBe(true)

    // The row it stands for was cut off the list.
    await show({ rows: chat({ lines: ['- [57] AXButton "Open photo"'] }) })
    await expect(press({ row: 57 })).resolves.toBe(false)
    await expect(press({ row: 4 })).resolves.toBe(true)

    await show({ rows: chat({ lines: ['- [0] AXButton "Open photo"'] }) })
    await expect(press({ row: 2 })).resolves.toBe(true)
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
  'a browser window without an address passes on its address field and nothing else',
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
        ],
      })
      expect(seen).toMatchObject({
        isError: false,
        text: expect.stringContaining('[2] AXTextField "Address and search bar"'),
      })
      expect(seen.text).not.toContain('Balance')
      await expect(sent({ actions: [click({ row: 4 })] })).resolves.toBe(false)
      await expect(sent({
        actions: [
          type({
            row: 2,
            value: 'news.example',
          }),
          ENTER,
        ],
      })).resolves.toBe(true)
    }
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
      await expect(sent({ actions: [action] })).resolves.toBe(false)
    }
  },
)
