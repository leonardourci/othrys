import type { Words } from './en.ts'

export const pt: Words = {
  language: 'pt-BR',
  path: '/pt/',
  title: 'Othrys: Claude Code, Codex e Pi num chat só',
  description: 'Othrys é um app gratuito e open source que roda seus agentes de código. Você fala com um orquestrador; ele inicia Claude Code, Codex e Pi lado a lado e acompanha cada tarefa até o merge, no seu próprio computador.',
  shareAlt: 'Othrys: sua mini fábrica de software. O chat e o quadro do app num computador e num celular.',
  skip: 'Ir para o conteúdo',
  nav: {
    label: 'Nesta página',
    how: 'Como funciona',
    features: 'O que ele faz',
    install: 'Instalar',
    other: 'English',
    otherLabel: 'Read in English',
    star: 'Star',
    starLabel: 'Dar uma estrela para o Othrys no GitHub',
    starCounted: 'Dar uma estrela para o Othrys no GitHub, {stars} até agora',
  },
  hero: {
    title: [
      'Sua mini',
      'fábrica de software',
    ],
    lead: 'O Othrys roda seus agentes de código. Você diz o que quer num chat só. Ele coloca Claude Code, Codex e Pi para trabalhar lado a lado, acompanha cada tarefa até o merge e te chama quando tem algo para decidir.',
    start: 'Instalar',
    code: 'Ver o código',
    facts: 'Gratuito e open source. Roda no seu computador.',
    film: 'O app Othrys num computador e num celular. Uma mensagem começada no celular é terminada no computador. O Titan responde, um novo agente aparece no quadro e outra tarefa recebe o merge.',
    pause: 'Pausar o filme',
    play: 'Ver o filme',
  },
  how: {
    title: 'Você decide, os agentes constroem',
    lead: 'Uma tarefa, da sua primeira frase até o merge.',
    steps: [
      [
        'Você conversa sobre a ideia',
        'Digite, fale ou mande um print. Feche a ideia com o Titan, seu orquestrador, antes de alguém escrever código.',
      ],
      [
        'O Titan distribui',
        'O plano vira tarefas num quadro. Cada uma ganha um agente, com o modelo certo para a dificuldade.',
      ],
      [
        'Os agentes trabalham lado a lado',
        'Cada um tem sua própria cópia do repositório, então cinco agentes nunca brigam pelo mesmo checkout.',
      ],
      [
        'O Titan fica de olho',
        'Checks que falham e comentários de review voltam para o agente que escreveu o código. Quem fica quieto demais leva um cutucão.',
      ],
      [
        'Sai o merge',
        'Você faz, o Titan faz, ou ele sai sozinho quando todos os checks passam. Você escolhe por projeto.',
      ],
    ],
    picture: 'Uma tarefa aberta chamada Speed up product search: o pull request 214 com os checks verdes, a descrição e o agente dizendo que está lendo os comentários do review.',
  },
  comparison: {
    title: 'Uma janela por agente ou um lugar para todos',
    before: 'Uma janela de chat para cada agente',
    after: 'Othrys',
    rows: [
      [
        'Você lembra qual janela faz o quê',
        'O quadro mostra cada tarefa e quem está nela',
      ],
      [
        'Você vai olhar se os checks passaram',
        'O agente fica sabendo o que falhou e corrige',
      ],
      [
        'Você explica o projeto de novo',
        'Os arquivos de memória vão junto',
      ],
      [
        'Você espera uma resposta para pedir a próxima',
        'As tarefas rodam lado a lado, cada uma na sua cópia',
      ],
      [
        'Você volta para a mesa para responder',
        'Você responde do celular',
      ],
    ],
  },
  subscriptions: {
    title: 'Todas as suas assinaturas trabalhando ao mesmo tempo',
    lead: 'Você já paga por esses agentes. O Othrys coloca cada conta de cada um deles para trabalhar.',
    facts: [
      [
        'Vários agentes, várias contas',
        'Claude Code, Codex e Pi rodam ao mesmo tempo, cada um com quantas contas você tiver. Outro agente de terminal entra com poucas linhas de configuração.',
      ],
      [
        'A conta com mais folga',
        'Uma tarefa nova vai para a conta com mais folga até o limite renovar. Assim, a cota que vence logo é usada primeiro.',
      ],
      [
        'Bateu no limite, a fila anda',
        'O Othrys avisa quando uma conta está acabando e segue trabalhando. Quando ela zera, as tarefas dela esperam e continuam sozinhas depois da renovação.',
      ],
    ],
    picture: 'A janela de uso: três contas inventadas de Claude Code e Codex, cada uma com seus limites, o que resta e quando renova, e os níveis que o Titan escolhe.',
  },
  phone: {
    title: 'Seus agentes continuam trabalhando enquanto você está no ônibus',
    lead: 'Celular e computador mostram o mesmo chat e o mesmo quadro, ao vivo. Comece uma frase em um e termine no outro.',
    facts: [
      [
        'É só falar',
        'Toque no microfone e fale, em português ou inglês. Um programa no seu computador transforma a fala em texto, então sua voz não sai dali.',
      ],
      [
        'Só seu',
        'O celular chega ao seu computador pelo Tailscale, sua rede privada. Nada fica aberto na internet.',
      ],
      [
        'No navegador ou como app',
        'Tem app para Mac, Linux e Android. Em todo o resto, o Othrys abre no navegador.',
      ],
    ],
    voice: 'Othrys num celular enquanto grava uma mensagem falada para o Titan.',
    board: 'O quadro num celular: os projetos storefront e billing-api com um cartão para cada tarefa em andamento.',
  },
  point: {
    title: 'Mostre exatamente do que você está falando',
    comment: [
      'Comente qualquer parte de uma resposta',
      'Marque as palavras, escreva sua nota ali mesmo e mande tudo de uma vez. Chega de colar o parágrafo de volta só para dizer “é este aqui”.',
    ],
    drawing: [
      'Peça um desenho e escreva nele',
      'Qualquer agente desenha. A página abre na tarefa, clara ou escura, como computador ou celular, e suas notas voltam para quem desenhou.',
    ],
    commentPicture: 'Uma frase da resposta do Titan está marcada, com uma nota embaixo: Rate limits first, please. A customer waits for them.',
    drawingPicture: 'O desenho de uma compra com cartões salvos. O passo Pick a card está marcado, com uma nota: Show the expiry date too.',
  },
  memory: {
    title: 'Você explica uma vez só',
    lead: 'Do que você gosta e como cada projeto funciona fica em arquivos Markdown que você pode ler e editar. O Titan e cada novo agente já começam sabendo.',
    more: 'Quando algo deve ficar guardado, peça um inscribe ao Titan. Para achar todo o resto existe o Oracle, que busca em todas as tarefas, decisões e notas.',
    file: '~/.othrys/projects/storefront/memory.md',
    content: `# Project storefront

## Preferences
- Botões dizem o que acontece: "Pagar", nunca "Enviar".
- Pull requests pequenos, uma ideia em cada um.

## Know-how
- Rode \`pnpm test:cart\` depois de mexer no carrinho.
- O índice da busca é gerado à noite. Teste com um novo.`,
  },
  machines: {
    title: 'Veja o que seus computadores estão fazendo',
    lead: 'Cinco agentes dão trabalho para um computador. O Othrys mostra temperatura, núcleos, memória e disco, e qual tarefa estava rodando naquela hora, neste computador e nos seus outros.',
    picture: 'A aba Machines: temperatura, núcleos e memória de um computador inventado nas últimas seis horas.',
  },
  yours: {
    title: 'Seu computador, seus arquivos',
    lead: 'Não existe nuvem do Othrys. Tarefas, conversas e memória são arquivos comuns numa pasta do seu computador.',
    tree: [
      [
        '~/.othrys/',
        '',
      ],
      [
        '  settings.json',
        'todas as configurações, edite à vontade',
      ],
      [
        '  memory/',
        'o que seus agentes lembram',
      ],
      [
        '  titans/',
        'seus chats e decisões',
      ],
      [
        '  projects/storefront/',
        '',
      ],
      [
        '    memory.md',
        'o que o projeto ensinou a eles',
      ],
      [
        '    tasks/',
        'cada tarefa com toda a sua história',
      ],
      [
        '  copies/',
        'uma cópia do repositório por agente',
      ],
      [
        '  documents/',
        'pesquisas, desenhos e guias',
      ],
    ],
    treeLabel: 'As pastas do Othrys',
    has: [
      'Open source com licença Apache-2.0, e vai continuar assim',
      'Nenhuma conta para criar, nada para assinar',
      'Sem rastreamento',
      'Configurações e memória exportadas com um comando',
    ],
    not: [
      'Não é mais um modelo: ele roda os agentes que você já usa',
      'Não é um serviço na nuvem: seu computador precisa estar ligado',
      'Não te prende: seu trabalho fica em repositórios Git comuns, e suas notas, em arquivos de texto',
    ],
    hasTitle: 'O que ele é',
    notTitle: 'O que ele não é',
  },
  everything: {
    title: 'Tudo o que ele faz',
    list: [
      [
        'Trabalho e vida pessoal separados',
        'Cada lado com suas pastas, suas contas e sua memória.',
      ],
      [
        'Vários orquestradores',
        'Cada Titan com seus projetos e seu chat.',
      ],
      [
        'O Oracle',
        'Uma busca só em todas as tarefas, decisões e notas.',
      ],
      [
        'Ideias',
        'Anote agora e arraste para um projeto quando chegar a hora.',
      ],
      [
        'Tarefas dentro de tarefas',
        'Solte um cartão sobre outro com Shift e ele vira parte dele.',
      ],
      [
        'Níveis',
        'Simples, médio, difícil ou premium: você define os modelos de cada um.',
      ],
      [
        'Fila de mensagens',
        'Deixe mensagens na fila enquanto o agente trabalha, ou mande uma na hora.',
      ],
      [
        'Lembretes',
        'O cartão volta na hora marcada, uma vez ou várias.',
      ],
      [
        'Pausa',
        'Pare uma tarefa, um projeto ou tudo, e retome depois.',
      ],
      [
        'Paradas seguras',
        'Se um agente roda pkill, só para o que ele mesmo iniciou.',
      ],
      [
        'Revisado antes do merge',
        'Com o deslop, o trabalho passa primeiro por revisão e limpeza.',
      ],
      [
        'Tempo e consumo',
        'Quanto cada tarefa rodou, o que esperou e quanto cada conta usou.',
      ],
      [
        'Uso por computador',
        'O que rodou em qual computador, e quanto ele suou.',
      ],
      [
        'Seu terminal também',
        'Sessões que você mesmo inicia podem aparecer ao lado das outras.',
      ],
      [
        'Cópias em ordem',
        'As cópias de tarefas prontas somem. Trabalho não salvo fica.',
      ],
      [
        'Imagens no chat',
        'Cole um print e veja as imagens que os agentes fazem.',
      ],
      [
        'Um comando para tudo',
        'O comando othrys responde a scripts e agentes em texto ou JSON.',
      ],
      [
        'O que mudou',
        'Cada mudança numa lista só, com seu pull request.',
      ],
    ],
  },
  install: {
    title: 'Instale',
    lead: 'Você precisa de Node 22.13 ou mais novo, pnpm, Git e pelo menos um agente já logado: Claude Code, Codex ou Pi.',
    copy: 'Copiar',
    copied: 'Copiado',
    then: 'Abra o endereço que aparecer. Seu primeiro Titan já está lá: adicione um projeto e diga o que você quer.',
    check: [
      'Se faltar alguma coisa, ',
      ' diz o que é e qual comando resolve.',
    ],
    more: [
      [
        'Pull requests',
        'Instale o GitHub CLI e faça login nele.',
        'https://cli.github.com/',
        'GitHub CLI',
      ],
      [
        'Seu celular',
        'Siga o guia do Tailscale ou deixe o Titan configurar.',
        'https://github.com/leonardourci/othrys/blob/main/docs/remote-access.md',
        'Abrir o Othrys no celular',
      ],
      [
        'Apps para Mac, Linux e Android',
        'Prontos para baixar. Os comandos acima trazem o que há de mais novo.',
        'https://github.com/leonardourci/othrys/releases/latest',
        'Última versão',
      ],
    ],
  },
  questions: {
    title: 'Perguntas comuns',
    list: [
      [
        'Quanto custa o Othrys?',
        'Nada. Você só paga as assinaturas dos agentes que já tem.',
      ],
      [
        'Meu código sai do meu computador?',
        'Pelo Othrys, não: ele não tem servidor próprio. Seus agentes falam com os provedores deles do mesmo jeito que já falam sem o Othrys, e o GitHub entra quando você usa pull requests.',
      ],
      [
        'O que os agentes podem fazer?',
        'Eles trabalham com acesso total no seu usuário e não perguntam antes de cada comando. Cada um tem sua própria cópia do repositório, e você escolhe quem faz o merge.',
      ],
      [
        'Dá para usar sem GitHub?',
        'Dá. Um projeto pode terminar as tarefas numa branch do Git. Pull requests, checks e merges são acompanhados quando ele está no GitHub.',
      ],
      [
        'E quando eu fecho o notebook?',
        'Os agentes rodam nesse computador, então param até ele acordar. Deixe o Othrys num computador que fica ligado e abra dos seus outros.',
      ],
      [
        'Em quais computadores ele roda?',
        'Mac e Linux. Não tem app para Windows. Celular e tablet abrem no navegador, e para Android também tem app.',
      ],
    ],
  },
  end: {
    title: 'Dê aos seus agentes um lugar para trabalhar',
    docs: 'Referência',
    changes: 'O que mudou',
    contributing: 'Contribuir',
    security: 'Segurança',
    credits: 'Apache-2.0. O símbolo da montanha é de Lorc, do game-icons.net, CC BY 3.0. Claude Code, Codex e Pi pertencem a seus donos.',
    notices: 'Fontes e ícones',
    made: 'Todas as imagens mostram o app de verdade com projetos inventados. O app é em inglês.',
  },
}
