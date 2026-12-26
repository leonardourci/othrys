export const en = {
  language: 'en',
  path: '/',
  title: 'Othrys: run Claude Code, Codex and Pi from one chat',
  description: 'Othrys is a free, open source app that runs your coding agents. Talk to one orchestrator; it starts Claude Code, Codex and Pi side by side and follows every task to the merge, on your own computer.',
  shareAlt: 'Othrys: your mini software factory. The chat and the board of the app on a computer and a phone.',
  skip: 'Skip to the content',
  nav: {
    label: 'On this page',
    how: 'How it works',
    features: 'What it does',
    install: 'Set it up',
    other: 'Português',
    otherLabel: 'Leia em português',
    star: 'Star',
    starLabel: 'Star Othrys on GitHub',
    starCounted: 'Star Othrys on GitHub, {stars} so far',
  },
  hero: {
    title: [
      'Your mini',
      'software factory',
    ],
    lead: 'Othrys runs your coding agents. Say what you want in one chat. It starts Claude Code, Codex and Pi side by side, follows every task until it is merged, and calls you when there is something to decide.',
    start: 'Set it up',
    code: 'Read the code',
    facts: 'Free and open source. Runs on your own computer.',
    film: 'The Othrys app on a computer and on a phone. A message begun on the phone is finished on the computer. Titan answers, a new worker appears on the board, and another task is merged.',
    pause: 'Pause the film',
    play: 'Play the film',
  },
  how: {
    title: 'You decide, agents build',
    lead: 'One task, from your first sentence to the merge.',
    steps: [
      [
        'You talk it through',
        'Type, speak or drop in a screenshot. Settle the idea with Titan, your orchestrator, before anybody writes code.',
      ],
      [
        'Titan hands it out',
        'The plan becomes tasks on a board. Each gets a worker, with a model that fits how hard the work is.',
      ],
      [
        'Workers build side by side',
        'Every worker has its own copy of the repository, so five agents never fight over one checkout.',
      ],
      [
        'Titan stays on it',
        'Failed checks and review comments go back to the worker that wrote the code. Quiet workers get a nudge.',
      ],
      [
        'It gets merged',
        'By you, by Titan, or by itself once every check is green. You choose for each project.',
      ],
    ],
    picture: 'An open task named Speed up product search: pull request 214 with green checks, its description, and the worker saying that it reads the review comments now.',
  },
  comparison: {
    title: 'One window per agent, or one place for all',
    before: 'A chat window for each agent',
    after: 'Othrys',
    rows: [
      [
        'You remember which window does what',
        'The board shows every task and who works on it',
      ],
      [
        'You look whether the checks are green',
        'The worker hears what failed and fixes it',
      ],
      [
        'You explain the project again',
        'Memory files come along',
      ],
      [
        'You wait for one answer, then ask the next',
        'Tasks run side by side, each in its own copy',
      ],
      [
        'You go back to your desk to answer',
        'You answer from your phone',
      ],
    ],
  },
  subscriptions: {
    title: 'All your subscriptions, working at once',
    lead: 'You already pay for these agents. Othrys puts every login of every one of them to work.',
    facts: [
      [
        'Several agents, several logins',
        'Claude Code, Codex and Pi run at the same time, each with as many accounts as you have. Another agent CLI joins with a few lines of settings.',
      ],
      [
        'The account with the most room',
        'A new task goes to the account that has the most left until its limit resets, so quota that ends soon is used first.',
      ],
      [
        'A limit is no dead end',
        'Othrys tells you when an account runs low and keeps going. When it is empty, its tasks wait and go on by themselves after the reset.',
      ],
    ],
    picture: 'The usage window: three made-up accounts for Claude Code and Codex, each with its limits, what is left and when it resets, and the levels Titan picks from.',
  },
  phone: {
    title: 'Your agents keep working while you are on the bus',
    lead: 'Phone and computer show the same live chat and board. Begin a sentence on one and finish it on the other.',
    facts: [
      [
        'Just talk',
        'Press the mic and speak, in English or Portuguese. A program on your computer turns it into text, so your voice stays with you.',
      ],
      [
        'Private by design',
        'Your phone reaches your computer through Tailscale, your own private network. Nothing is opened to the internet.',
      ],
      [
        'In any browser, or as an app',
        'There are apps for Mac, Linux and Android. Everything else opens Othrys in the browser.',
      ],
    ],
    voice: 'Othrys on a phone while it records a spoken message to Titan.',
    board: 'The board on a phone: the projects storefront and billing-api with a card for each running task.',
  },
  point: {
    title: 'Point at what you mean',
    comment: [
      'Comment on any part of an answer',
      'Mark the words, write your note right there, and send the whole batch at once. No more pasting a paragraph back to say “this one”.',
    ],
    drawing: [
      'Look at a drawing and write on it',
      'Ask any agent to draw it. The page opens on the task, in light or dark, as a computer or a phone. Your notes go back to the agent that drew it.',
    ],
    commentPicture: 'A sentence in Titan’s answer is marked, with a note under it: Rate limits first, please. A customer waits for them.',
    drawingPicture: 'A drawing of a checkout with saved cards. The step Pick a card is marked, with a note: Show the expiry date too.',
  },
  memory: {
    title: 'You explain things once',
    lead: 'What you like and how a project works is kept in Markdown files that you can read and edit. Titan and every new worker start with them.',
    more: 'Ask Titan to inscribe what should last. For everything else there is the Oracle: it searches all tasks, decisions and notes.',
    file: '~/.othrys/projects/storefront/memory.md',
    content: `# Project storefront

## Preferences
- Buttons say what happens: "Pay", never "Submit".
- Small pull requests, one idea each.

## Know-how
- Run \`pnpm test:cart\` after every change to the cart.
- The search index is built at night. Test with a new one.`,
  },
  machines: {
    title: 'See what your computers are doing',
    lead: 'Five agents can keep a computer busy. Othrys shows heat, cores, memory and disk, and which task was running at that moment, for this computer and your others.',
    picture: 'The Machines tab: heat, cores and memory of a made-up computer over the last six hours.',
  },
  yours: {
    title: 'Your computer, your files',
    lead: 'There is no Othrys cloud. Tasks, conversations and memory are plain files in one folder on your computer.',
    tree: [
      [
        '~/.othrys/',
        '',
      ],
      [
        '  settings.json',
        'every setting, yours to edit',
      ],
      [
        '  memory/',
        'what your agents remember',
      ],
      [
        '  titans/',
        'your chats and decisions',
      ],
      [
        '  projects/storefront/',
        '',
      ],
      [
        '    memory.md',
        'what a project taught them',
      ],
      [
        '    tasks/',
        'each task with its whole history',
      ],
      [
        '  copies/',
        'a repository copy per worker',
      ],
      [
        '  documents/',
        'research, designs and guides',
      ],
    ],
    treeLabel: 'The folders of an Othrys home',
    has: [
      'Open source under Apache-2.0, and it stays open source',
      'No account to make, nothing to subscribe to',
      'No tracking',
      'Export your settings and memory with one command',
    ],
    not: [
      'Not another model: it runs the agents you already use',
      'Not a hosted service: your computer has to be on',
      'Not a lock-in: your work is in ordinary Git repositories, your notes are text files',
    ],
    hasTitle: 'What you get',
    notTitle: 'What it is not',
  },
  everything: {
    title: 'Everything it does',
    list: [
      [
        'Work and personal apart',
        'Each side has its own folders, accounts and memory.',
      ],
      [
        'Several orchestrators',
        'Give each Titan its own projects and its own chat.',
      ],
      [
        'The Oracle',
        'One search over all tasks, decisions and notes.',
      ],
      [
        'Ideas',
        'Write one down now, drag it onto a project when its time comes.',
      ],
      [
        'Tasks in tasks',
        'Drop a card on another with Shift and it becomes a part of it.',
      ],
      [
        'Levels',
        'Simple, medium, hard or premium: you set the models for each.',
      ],
      [
        'Message queue',
        'Line up messages while an agent works, or send one right now.',
      ],
      [
        'Reminders',
        'A card comes back at the time you set, once or again and again.',
      ],
      [
        'Pause',
        'Stop one task, one project or everything, and resume it later.',
      ],
      [
        'Safe stops',
        'When an agent runs pkill, only what it started itself is stopped.',
      ],
      [
        'Checked before the merge',
        'With deslop, work is reviewed and cleaned up first.',
      ],
      [
        'Time and spending',
        'How long a task ran, what waited, and what each account used.',
      ],
      [
        'Use by machine',
        'What ran on which computer, and how hard it worked.',
      ],
      [
        'Your terminal too',
        'Sessions you start yourself can show up beside the others.',
      ],
      [
        'Tidy copies',
        'Copies of finished tasks go away. Unsaved work stays.',
      ],
      [
        'Pictures in the chat',
        'Paste a screenshot, and see the ones agents make.',
      ],
      [
        'A command for everything',
        'The othrys command gives scripts and agents plain text or JSON.',
      ],
      [
        'What changed',
        'Every change in one list, with its pull request.',
      ],
    ],
  },
  install: {
    title: 'Set it up',
    lead: 'You need Node 22.13 or newer, pnpm, Git, and at least one agent you are signed in to: Claude Code, Codex or Pi.',
    copy: 'Copy',
    copied: 'Copied',
    then: 'Open the address it prints. Your first Titan is already there: add a project and tell it what you want.',
    check: [
      'If something is missing, ',
      ' names it, each with the command that fixes it.',
    ],
    more: [
      [
        'Pull requests',
        'Install the GitHub CLI and sign in with it.',
        'https://cli.github.com/',
        'GitHub CLI',
      ],
      [
        'Your phone',
        'Follow the guide for Tailscale, or let Titan set it up.',
        'https://github.com/leonardourci/othrys/blob/main/docs/remote-access.md',
        'Open Othrys from your phone',
      ],
      [
        'Mac, Linux and Android apps',
        'Ready to download. The commands above give you what is newest.',
        'https://github.com/leonardourci/othrys/releases/latest',
        'Latest release',
      ],
    ],
  },
  questions: {
    title: 'Good to know',
    list: [
      [
        'What does Othrys cost?',
        'Nothing. You pay only for the agent subscriptions you already have.',
      ],
      [
        'Does my code leave my computer?',
        'Not through Othrys: it has no server of its own. Your agents talk to their providers exactly as they do without it, and GitHub is contacted when you use pull requests.',
      ],
      [
        'What may the agents do?',
        'They work with full access under your user and do not ask before each command. Every worker has its own copy of the repository, and you choose who merges.',
      ],
      [
        'Can I use it without GitHub?',
        'Yes. A project can finish its tasks on a Git branch. Pull requests, checks and merges are followed when it is on GitHub.',
      ],
      [
        'What happens when I close my laptop?',
        'The agents run on that computer, so they rest until it is awake again. Leave Othrys on a computer that stays on, and open it from your others.',
      ],
      [
        'Which computers does it run on?',
        'Mac and Linux. There is no Windows app. A phone or tablet opens it in the browser, and Android has an app too.',
      ],
    ],
  },
  end: {
    title: 'Give your agents a place to work',
    docs: 'Reference',
    changes: 'What changed',
    contributing: 'Contribute',
    security: 'Security',
    credits: 'Apache-2.0. The mountain mark is by Lorc from game-icons.net, CC BY 3.0. Claude Code, Codex and Pi belong to their owners.',
    notices: 'Fonts and icons',
    made: 'All pictures show the real app with made-up projects.',
  },
}

export type Words = typeof en
