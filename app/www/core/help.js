// "How do I …?" answers. Each topic says which screen to open, which spot to point
// at (a CSS selector the screen has), the steps in Telugu and English, and the one
// sentence that does it by voice. Used by the assistant (spoken answer) and the
// screen (opens the page and highlights the spot).

export const HELP = {
  bill: {
    page: "bill", target: "#mic",
    te: ["మైక్ నొక్కి సరుకు, ఎంత, ధర చెప్పండి: \"టమాట 2 కిలోలు, కిలో 40\".", "ఇంకా కావాలంటే: \"ఇంకో కిలో టమాట\".", "మొత్తం అడగండి: \"బిల్లు ఎంత అయింది\".", "చివరగా: \"నెక్స్ట్ కస్టమర్\", తర్వాత నగదా/UPI/అప్పా చెప్పండి."],
    en: ["Tap the mic and say item, quantity and price: \"tomato 2 kilo, 40 a kilo\".", "For more: \"one more kilo tomato\".", "Ask the total: \"bill entha\".", "Finish: \"next customer\", then say cash, UPI or credit."],
  },
  set_price: {
    page: "prices", target: "#price-grid .price:not(.add)",
    te: ["వాయిస్‌తో: \"టమోటా కేజీ 30 సెట్ చేయి\".", "లేదా సరుకులు → సరుకు మీద నొక్కండి → అమ్మే ధర → సేవ్."],
    en: ["By voice: \"set tomato 30 a kilo\".", "Or Items → tap the item → Selling price → Save."],
  },
  add_item: {
    page: "prices", target: ".price.add",
    te: ["కొత్త సరుకు పేరుతో నేరుగా చెప్పండి: \"సేమియా 2 ప్యాకెట్లు 20\". నేనే చేర్చుకుంటాను.", "లేదా సరుకులు → + నొక్కి పేరు, యూనిట్, ధర పెట్టండి."],
    en: ["Just say it with its name: \"vermicelli 2 packets 20\" and I add it.", "Or Items → + and enter name, unit and price."],
  },
  stock_add: {
    page: "prices", target: "#price-grid .price:not(.add)",
    te: ["సరుకు వచ్చినప్పుడు చెప్పండి: \"50 కిలో బియ్యం వచ్చింది, కిలో 45\".", "అప్పు మీద అయితే: \"... రవి నుంచి అప్పు\".", "లేదా సరుకులు → సరుకు → \"+ సరుకు వచ్చింది\"."],
    en: ["When goods arrive say: \"50 kilo rice came, 45 a kilo\".", "On credit: \"... from Ravi on credit\".", "Or Items → the item → \"+ Stock came in\"."],
  },
  stock_adjust: {
    page: "prices", target: "#price-grid .price:not(.add)",
    te: ["లెక్కపెట్టిన నిల్వ చెప్పండి: \"బియ్యం స్టాక్ 20 కిలోలు చెయ్యి\".", "కొన్న ధర: \"బియ్యం కొన్న ధర 45\".", "హెచ్చరిక: \"బియ్యం 10 కిలోల కంటే తక్కువైతే చెప్పు\".", "లేదా సరుకులు → సరుకు → నిల్వ."],
    en: ["Say the counted stock: \"rice stock 20 kilo\".", "Cost price: \"rice cost price 45\".", "Alert: \"alert me when rice is below 10 kilo\".", "Or Items → the item → Stock."],
  },
  stock_view: {
    page: "stock", target: "#stock-tiles",
    te: ["స్టాక్ విశ్లేషణ ఇక్కడ ఉంది.", "అడగండి: \"ఏమి అయిపోతున్నాయి\", \"ఏమి కొనాలి\", \"స్టాక్ విలువ ఎంత\", \"బియ్యం ఇంకా ఎన్ని రోజులు\"."],
    en: ["This is the stock analysis.", "Ask: \"what is running out\", \"what should I buy\", \"stock value\", \"how many days will rice last\"."],
  },
  credit: {
    page: "bill", target: "#pay-more",
    te: ["బిల్లు చేశాక చెప్పండి: \"రమేష్ పేరు మీద అప్పు\".", "కొంత ఇచ్చి మిగతాది అప్పు అయితే: \"UPI 200, మిగతాది అప్పు\".", "లేదా ఈ \"అప్పు…\" బటన్ నొక్కండి."],
    en: ["After the bill say: \"credit on Ramesh\".", "Part paid: \"UPI 200, rest on credit\".", "Or tap this \"Credit…\" button."],
  },
  settle: {
    page: "khata", target: "#khata-body",
    te: ["కొంత కడితే: \"రమేష్ 100 కట్టాడు\".", "మొత్తం కడితే: \"రమేష్ ఖాతా మొత్తం తీసేయి\".", "లేదా అప్పులు → పేరు → జమ చేయి."],
    en: ["Part payment: \"Ramesh paid 100\".", "All of it: \"clear Ramesh's account\".", "Or Credit → the name → Record payment."],
  },
  customer: {
    page: "khata", target: "#khata-body",
    te: ["పేరు చెప్పండి: \"రమేష్\" లేదా \"రమేష్ ఖాతా చూపించు\".", "బిల్లులు, మొత్తం ఖర్చు, ఏ రోజు నుంచి బాకీ, నెల వారీ బిల్లులు చూపిస్తుంది."],
    en: ["Say the name: \"Ramesh\" or \"show Ramesh's account\".", "You see bills, total spent, owing since when, and bills by month."],
  },
  discount: {
    page: "bill", target: "#total-wrap",
    te: ["\"10 రూపాయలు తగ్గింపు\" లేదా \"5 శాతం తగ్గింపు\" అనండి.", "తీసేయాలంటే: \"తగ్గింపు తీసేయి\"."],
    en: ["Say \"10 rupees discount\" or \"5 percent discount\".", "To remove: \"remove discount\"."],
  },
  upi: {
    page: "bill", target: "[data-pay=upi]",
    te: ["ముందు సెట్టింగ్స్ → చెల్లింపులు లో మీ UPI ID పెట్టండి.", "బిల్లు తర్వాత UPI నొక్కితే అదే మొత్తంతో QR వస్తుంది.", "డబ్బు వచ్చాక \"వచ్చింది · సేవ్\" నొక్కండి."],
    en: ["First add your UPI ID in Settings → Payments.", "After the bill tap UPI: a QR with the exact amount appears.", "Once the money arrives tap \"Received · Save\"."],
  },
  expense: {
    page: "book", target: ".actions",
    te: ["చెప్పండి: \"కరెంట్ బిల్ 500 కట్టాను\" లేదా \"అద్దె 3000 ఖర్చు\".", "లేదా రిపోర్ట్ → + ఖర్చు."],
    en: ["Say: \"current bill 500 kattanu\" or \"rent 3000 expense\".", "Or Reports → + Expense."],
  },
  reports: {
    page: "book", target: "#rep-tiles",
    te: ["అడగండి: \"ఈరోజు లాభం ఎంత\", \"ఈ వారం లాభం\", \"ఈ నెల ఎంత అమ్మాను\", \"ఏవి ఎక్కువ అమ్ముడుపోయాయి\", \"నష్టం ఎందుకు\".", "రిపోర్ట్ సెట్టింగ్స్‌లో కూడా ఉంది."],
    en: ["Ask: \"today's profit\", \"profit this week\", \"sales this month\", \"best sellers\", \"why a loss\".", "Reports is also in Settings."],
  },
  history: {
    page: "history", target: "#hist-search",
    te: ["పాత బిల్లులు ఇక్కడ: పేరు, సరుకు లేదా బిల్లు నంబర్‌తో వెతకండి.", "అడగండి: \"నిన్నటి బిల్లులు\", \"బిల్లు 12 చూపించు\", \"UPI బిల్లులు\"."],
    en: ["Old bills are here: search by name, item or bill number.", "Ask: \"yesterday's bills\", \"show bill 12\", \"UPI bills\"."],
  },
  backup: {
    page: "settings", target: null,
    te: ["సెట్టింగ్స్ → డేటా & బ్యాకప్ → \"బ్యాకప్ ఫైల్ సేవ్\".", "కొత్త ఫోన్‌లో \"బ్యాకప్ నుంచి తిరిగి తెచ్చు\"."],
    en: ["Settings → Data & backup → \"Save backup file\".", "On a new phone use \"Restore from backup\"."],
  },
  overview: {
    page: "bill", target: "#mic",
    te: ["మైక్ నొక్కి మాట్లాడండి: బిల్లు, అప్పు, నిల్వ, లాభం, పాత బిల్లులు: అన్నీ వాయిస్‌తో.", "ఏదైనా ఎలా చేయాలో అడగండి: \"స్టాక్ ఎలా ఆడ్ చేయాలి\", \"అప్పు ఎలా రాయాలి\"."],
    en: ["Tap the mic and talk: bills, credit, stock, profit, old bills, all by voice.", "Ask how to do anything: \"how to add stock\", \"how to write credit\"."],
  },
};

const TOPIC_WORDS = [
  ["stock_add", /stock|స్టాక్|nilva|నిల్వ|saruku vach|సరుకు వచ్|purchase|vachindi|వచ్చింది/],
  ["set_price", /price|rate|dhara|ధర|రేటు|రేట్/],
  ["add_item", /new item|kotha saruku|కొత్త సరుకు|item add|సరుకు చేర్చ/],
  ["settle", /kattadu|కట్టాడు|jama|జమ|clear|క్లియర్|settle/],
  ["credit", /appu|అప్పు|credit|khata|ఖాతా|udhar/],
  ["customer", /customer|కస్టమర్|account/],
  ["discount", /discount|తగ్గింపు|thaggimpu/],
  ["upi", /upi|యూపీఐ|qr|phonepe|gpay/],
  ["expense", /expense|kharchu|ఖర్చు/],
  ["reports", /report|రిపోర్ట్|labham|లాభం|profit|analysis|విశ్లేషణ/],
  ["history", /old bill|patha bill|పాత బిల్ల|previous|history|చరిత్ర/],
  ["backup", /backup|బ్యాకప్|restore/],
  ["bill", /bill|బిల్లు|billing/],
];

/** Which help topic a question is about ("stock ela add cheyali" -> stock_add). */
export function helpTopic(text) {
  const t = String(text || "").toLowerCase();
  if (/(stock|స్టాక్|nilva|నిల్వ)/.test(t) && /(chupinch|చూపించ|analysis|విశ్లేషణ|chudal|చూడాల)/.test(t)) return "stock_view";
  const stockish = /(stock|స్టాక్|nilva|నిల్వ)/.test(t);
  if (stockish && /(adjust|sari|సరి|correct|count|lekka|లెక్క|marchu|మార్చ|cost|కొన్న ధర|alert|హెచ్చరిక)/.test(t)) return "stock_adjust";
  for (const [topic, re] of TOPIC_WORDS) if (re.test(t)) return topic;
  return "overview";
}
