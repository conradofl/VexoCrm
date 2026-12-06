// Exemplos de pedido para o Vex (06/12/2026, pedido do Conrado: "quem não sabe mexer nem pedir"). Cada um vira o texto
// da caixa ao clicar; o que está entre colchetes a pessoa troca pelo dela. Mesmos exemplos do manual do Vex.
export interface ExemploVex {
  titulo: string;
  quando: string;
  pedido: string;
}

export const EXEMPLOS_VEX: ExemploVex[] = [
  {
    titulo: "Teste A/B/C de abertura",
    quando: "Quer descobrir que tipo de mensagem faz mais gente responder",
    pedido:
      "Tenho uma promoção de [produto] com [desconto ou condição] até [data]. Monta 3 campanhas para testar: uma abertura curiosa, uma direta e uma com pergunta. Depois que a pessoa responder, manda a oferta, as fotos que anexei e o link [seu link].",
  },
  {
    titulo: "Reativar quem já comprou",
    quando: "Clientes antigos que sumiram",
    pedido:
      "Quero falar com quem já comprou de mim e sumiu. Abertura bem pessoal, sem cara de propaganda. Quem responder recebe o áudio que anexei e uma condição especial só para quem já é cliente: [condição].",
  },
  {
    titulo: "Pergunta e bastão para o vendedor",
    quando: "Quer que só quem tem interesse chegue no time",
    pedido:
      "Pergunta se a pessoa tem interesse em [serviço], Sim ou Não. Quem disser Sim recebe o vídeo que anexei e passa para o time, alternando entre os chips dos vendedores. Quem disser Não, agradece e encerra.",
  },
  {
    titulo: "Lançamento com lembrete",
    quando: "Produto novo ou lista de espera",
    pedido:
      "Vou lançar [produto] no dia [data]. Abre com curiosidade, sem contar tudo. Quem responder recebe a foto e o link da lista de espera [link]. Quem não responder em 2 dias recebe um lembrete curto.",
  },
  {
    titulo: "Convite para evento",
    quando: "Evento, aula, live ou inauguração",
    pedido:
      "Evento [nome] no dia [data], às [hora], em [lugar]. Convite curto e animado. Depois da resposta, manda a foto do lugar e o link de inscrição [link] e pergunta se a pessoa vai levar alguém.",
  },
  {
    titulo: "Pergunta de 3 caminhos",
    quando: "Cada pessoa tem uma dor diferente",
    pedido:
      "Pergunta o que a pessoa mais procura hoje: 1 preço, 2 rapidez, 3 qualidade. Cada resposta recebe uma mensagem diferente mostrando como a [sua empresa] resolve aquilo, com a foto que combina. No fim, passa para o time.",
  },
  {
    titulo: "Recado do dono",
    quando: "Quer soar como conversa, não como anúncio",
    pedido:
      "Quero que pareça conversa minha. Abertura perguntando se pode mandar um recado rápido. Quem responder recebe o meu áudio que anexei e depois o link [link]. Nada de linguagem de propaganda.",
  },
  {
    titulo: "Orçamento parado",
    quando: "Gente que pediu orçamento e não fechou",
    pedido:
      "Para quem pediu orçamento e não fechou. Abertura lembrando do orçamento de [produto]. Pergunta o que travou: 1 preço, 2 ainda pesquisando, 3 já comprei. Preço recebe [condição especial]; pesquisando recebe as fotos de clientes que anexei; já comprei, agradece e encerra.",
  },
];

export const DICAS_VEX = [
  "Conte o que vende, para quem, a oferta e até quando. Quanto mais o Vex sabe, melhor ele cria.",
  "Anexe o material que quer usar: fotos, vídeo, áudio. Ele decide onde cada um entra.",
  "Não gostou? Peça do seu jeito: \"abertura mais curta\", \"tira o vídeo\", \"faz mais uma versão\".",
  "Nada sai sozinho: vira rascunho, você revisa na Jornada, escolhe o chip e dispara.",
];
