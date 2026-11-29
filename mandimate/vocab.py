"""Telugu + English (+ common Hindi) vocabulary for a vegetable stall.

Speech-to-text returns Telugu either in Telugu script or romanised, often mixed
with English ("tomato rendu kilo, kilo 40"). Every word is listed in both forms
where we know them. The spellings are a first pass and MUST be checked with
native speakers and real vendors (docs/vendor-interviews.md); add the variants
you hear to these tables, not to the parser.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from mandimate.billing import Unit


@dataclass(frozen=True)
class Item:
    key: str
    english: str
    telugu: str  # Telugu script, for display and speech
    default_unit: Unit
    aliases: tuple[str, ...]


ITEMS: tuple[Item, ...] = (
    Item(
        "tomato",
        "Tomato",
        "టమాట",
        Unit.KG,
        (
            "tomato",
            "tomatoes",
            "tamata",
            "tamatalu",
            "tomatolu",
            "tamatar",
            "టమాట",
            "టమాటా",
            "టొమాటో",
            "టమోటా",
        ),
    ),
    Item(
        "onion",
        "Onion",
        "ఉల్లిపాయ",
        Unit.KG,
        (
            "onion",
            "onions",
            "ullipaya",
            "ullipayalu",
            "ullipaayalu",
            "ulli",
            "erra gadda",
            "pyaz",
            "pyaaz",
            "ఉల్లిపాయ",
            "ఉల్లిపాయలు",
            "ఉల్లి",
            "ఎర్రగడ్డ",
        ),
    ),
    Item(
        "potato",
        "Potato",
        "బంగాళదుంప",
        Unit.KG,
        (
            "potato",
            "potatoes",
            "aloo",
            "alu",
            "aalugadda",
            "alugadda",
            "bangaladumpa",
            "bangala dumpa",
            "bangaladumpalu",
            "ఆలుగడ్డ",
            "బంగాళదుంప",
            "బంగాళాదుంప",
            "ఆలూ",
            "బంగాళదుంపలు",
        ),
    ),
    Item(
        "brinjal",
        "Brinjal",
        "వంకాయ",
        Unit.KG,
        ("brinjal", "brinjals", "eggplant", "baingan", "vankaya", "vankayalu", "వంకాయ", "వంకాయలు"),
    ),
    Item(
        "okra",
        "Lady's finger",
        "బెండకాయ",
        Unit.KG,
        (
            "okra",
            "ladies finger",
            "lady finger",
            "ladyfinger",
            "bhindi",
            "bendakaya",
            "bendakayalu",
            "benda",
            "బెండకాయ",
            "బెండకాయలు",
        ),
    ),
    Item(
        "green_chilli",
        "Green chilli",
        "పచ్చిమిర్చి",
        Unit.KG,
        (
            "green chilli",
            "green chillies",
            "chilli",
            "chillies",
            "mirchi",
            "pachi mirchi",
            "pachimirchi",
            "mirapakaya",
            "mirapakayalu",
            "పచ్చిమిర్చి",
            "మిర్చి",
            "మిరపకాయ",
            "మిరపకాయలు",
        ),
    ),
    Item("carrot", "Carrot", "క్యారెట్", Unit.KG, ("carrot", "carrots", "gajar", "క్యారెట్", "క్యారెట్లు")),
    Item("beans", "Beans", "బీన్స్", Unit.KG, ("beans", "french beans", "బీన్స్")),
    Item("cabbage", "Cabbage", "క్యాబేజీ", Unit.KG, ("cabbage", "cabbages", "patta gobi", "క్యాబేజీ")),
    Item(
        "cauliflower",
        "Cauliflower",
        "కాలీఫ్లవర్",
        Unit.PIECE,
        ("cauliflower", "cauliflowers", "gobi", "phool gobi", "కాలీఫ్లవర్", "గోబీ"),
    ),
    Item(
        "beetroot",
        "Beetroot",
        "బీట్‌రూట్",
        Unit.KG,
        ("beetroot", "beetroots", "beet", "బీట్‌రూట్", "బీట్రూట్"),
    ),
    Item(
        "capsicum",
        "Capsicum",
        "క్యాప్సికం",
        Unit.KG,
        ("capsicum", "bell pepper", "simla mirchi", "క్యాప్సికం"),
    ),
    Item(
        "cucumber",
        "Cucumber",
        "దోసకాయ",
        Unit.KG,
        ("cucumber", "cucumbers", "dosakaya", "dosakayalu", "kheera", "దోసకాయ", "దోసకాయలు"),
    ),
    Item(
        "bottle_gourd",
        "Bottle gourd",
        "సొరకాయ",
        Unit.PIECE,
        ("bottle gourd", "lauki", "sorakaya", "anapakaya", "సొరకాయ", "ఆనపకాయ"),
    ),
    Item(
        "ridge_gourd",
        "Ridge gourd",
        "బీరకాయ",
        Unit.KG,
        ("ridge gourd", "beerakaya", "beerakayalu", "turai", "బీరకాయ", "బీరకాయలు"),
    ),
    Item(
        "bitter_gourd",
        "Bitter gourd",
        "కాకరకాయ",
        Unit.KG,
        ("bitter gourd", "karela", "kakarakaya", "kakarakayalu", "కాకరకాయ", "కాకరకాయలు"),
    ),
    Item(
        "drumstick",
        "Drumstick",
        "మునగకాయ",
        Unit.PIECE,
        (
            "drumstick",
            "drumsticks",
            "munagakaya",
            "munagakayalu",
            "mulakkada",
            "మునగకాయ",
            "మునగకాయలు",
            "ములక్కాడ",
        ),
    ),
    Item(
        "raw_banana",
        "Raw banana",
        "అరటికాయ",
        Unit.PIECE,
        ("raw banana", "aratikaya", "aratikayalu", "అరటికాయ", "అరటికాయలు"),
    ),
    Item("ginger", "Ginger", "అల్లం", Unit.KG, ("ginger", "adrak", "allam", "అల్లం")),
    Item(
        "garlic",
        "Garlic",
        "వెల్లుల్లి",
        Unit.KG,
        ("garlic", "lehsun", "vellulli", "vellulli payalu", "వెల్లుల్లి"),
    ),
    Item(
        "lemon",
        "Lemon",
        "నిమ్మకాయ",
        Unit.PIECE,
        ("lemon", "lemons", "nimbu", "nimmakaya", "nimmakayalu", "నిమ్మకాయ", "నిమ్మకాయలు"),
    ),
    Item(
        "coriander",
        "Coriander",
        "కొత్తిమీర",
        Unit.BUNCH,
        ("coriander", "dhaniya", "kothimeera", "kottimira", "kothimira", "కొత్తిమీర"),
    ),
    Item(
        "curry_leaves",
        "Curry leaves",
        "కరివేపాకు",
        Unit.BUNCH,
        ("curry leaves", "curry leaf", "karivepaku", "karivepaaku", "కరివేపాకు"),
    ),
    Item("mint", "Mint", "పుదీనా", Unit.BUNCH, ("mint", "pudina", "pudeena", "పుదీనా")),
    Item(
        "spinach",
        "Spinach",
        "పాలకూర",
        Unit.BUNCH,
        ("spinach", "palak", "palakura", "palakoora", "పాలకూర"),
    ),
    Item(
        "coconut",
        "Coconut",
        "కొబ్బరికాయ",
        Unit.PIECE,
        ("coconut", "coconuts", "kobbari", "kobbarikaya", "కొబ్బరికాయ", "కొబ్బరి"),
    ),
    Item(
        "sweet_corn",
        "Sweet corn",
        "మొక్కజొన్న",
        Unit.PIECE,
        ("sweet corn", "corn", "mokkajonna", "మొక్కజొన్న"),
    ),
)

ITEMS_BY_KEY = {item.key: item for item in ITEMS}

# --- numbers -----------------------------------------------------------------

UNITS_WORDS: dict[str, int] = {
    # English
    "zero": 0,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "a": 1,
    "an": 1,
    # Telugu, romanised
    "okati": 1,
    "okkati": 1,
    "oka": 1,
    "okka": 1,
    "rendu": 2,
    "moodu": 3,
    "mudu": 3,
    "naalugu": 4,
    "nalugu": 4,
    "aidu": 5,
    "ayidu": 5,
    "aaru": 6,
    "aru": 6,
    "edu": 7,
    "yedu": 7,
    "enimidi": 8,
    "yenimidi": 8,
    "tommidi": 9,
    "thommidi": 9,
    # Telugu script
    "ఒకటి": 1,
    "ఒక": 1,
    "ఒక్క": 1,
    "రెండు": 2,
    "మూడు": 3,
    "నాలుగు": 4,
    "ఐదు": 5,
    "అయిదు": 5,
    "ఆరు": 6,
    "ఏడు": 7,
    "ఎనిమిది": 8,
    "తొమ్మిది": 9,
}

TEENS_WORDS: dict[str, int] = {
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
    "padi": 10,
    "padakondu": 11,
    "pannendu": 12,
    "padamudu": 13,
    "padhnaalugu": 14,
    "padihenu": 15,
    "padahaaru": 16,
    "padihedu": 17,
    "padhenimidi": 18,
    "panthommidi": 19,
    "పది": 10,
    "పదకొండు": 11,
    "పన్నెండు": 12,
    "పదమూడు": 13,
    "పధ్నాలుగు": 14,
    "పదిహేను": 15,
    "పదహారు": 16,
    "పదిహేడు": 17,
    "పద్దెనిమిది": 18,
    "పంతొమ్మిది": 19,
}

TENS_WORDS: dict[str, int] = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
    "iravai": 20,
    "iruvai": 20,
    "muppai": 30,
    "muppay": 30,
    "nalabhai": 40,
    "nalabai": 40,
    "nalabhay": 40,
    "yabhai": 50,
    "yabai": 50,
    "ebhai": 50,
    "aravai": 60,
    "debbai": 70,
    "debbay": 70,
    "enabhai": 80,
    "enabai": 80,
    "tombhai": 90,
    "tombai": 90,
    "thombhai": 90,
    "ఇరవై": 20,
    "ముప్పై": 30,
    "ముప్పయి": 30,
    "నలభై": 40,
    "యాభై": 50,
    "అరవై": 60,
    "డెబ్బై": 70,
    "ఎనభై": 80,
    "తొంభై": 90,
}

HUNDRED_WORDS = {"hundred", "vanda", "vandha", "vandala", "vandalu", "వంద", "వందల", "వందలు"}

# "and a half", "ara kilo" ...
HALF_WORDS = {"half", "ara", "arra", "అర"}
QUARTER_WORDS = {"quarter", "pavu", "paavu", "pav", "paav", "పావు"}
THREE_QUARTER_WORDS = {"mukkal", "muppavu", "muppaavu", "ముప్పావు", "ముక్కాల్"}

# "okatinnara" (one and a half), "rendunnara" (two and a half) ...
NNARA_FORMS: dict[str, Decimal] = {
    "okatinnara": Decimal("1.5"),
    "okkatinnara": Decimal("1.5"),
    "okatinara": Decimal("1.5"),
    "rendunnara": Decimal("2.5"),
    "rendunara": Decimal("2.5"),
    "moodunnara": Decimal("3.5"),
    "mudunnara": Decimal("3.5"),
    "naalugunnara": Decimal("4.5"),
    "nalugunnara": Decimal("4.5"),
    "aidunnara": Decimal("5.5"),
    "ఒకటిన్నర": Decimal("1.5"),
    "రెండున్నర": Decimal("2.5"),
    "మూడున్నర": Decimal("3.5"),
    "నాలుగున్నర": Decimal("4.5"),
    "ఐదున్నర": Decimal("5.5"),
}

# --- units and markers ----------------------------------------------------------

UNIT_WORDS: dict[str, Unit] = {
    "kg": Unit.KG,
    "kgs": Unit.KG,
    "kilo": Unit.KG,
    "kilos": Unit.KG,
    "kilolu": Unit.KG,
    "kilogram": Unit.KG,
    "kilograms": Unit.KG,
    "kegi": Unit.KG,
    "kg.": Unit.KG,
    "కిలో": Unit.KG,
    "కిలోలు": Unit.KG,
    "కేజీ": Unit.KG,
    "కేజీలు": Unit.KG,
    "g": Unit.G,
    "gm": Unit.G,
    "gms": Unit.G,
    "gram": Unit.G,
    "grams": Unit.G,
    "gramulu": Unit.G,
    "graamulu": Unit.G,
    "గ్రాము": Unit.G,
    "గ్రాములు": Unit.G,
    "piece": Unit.PIECE,
    "pieces": Unit.PIECE,
    "pc": Unit.PIECE,
    "pcs": Unit.PIECE,
    "mukka": Unit.PIECE,
    "mukkalu": Unit.PIECE,
    "ముక్క": Unit.PIECE,
    "ముక్కలు": Unit.PIECE,
    "dozen": Unit.DOZEN,
    "dajanu": Unit.DOZEN,
    "dozenu": Unit.DOZEN,
    "డజను": Unit.DOZEN,
    "bunch": Unit.BUNCH,
    "bunches": Unit.BUNCH,
    "katta": Unit.BUNCH,
    "kattalu": Unit.BUNCH,
    "కట్ట": Unit.BUNCH,
    "కట్టలు": Unit.BUNCH,
}

RUPEE_WORDS = {
    "rupees",
    "rupee",
    "rs",
    "rs.",
    "₹",
    "rupayalu",
    "rupaayalu",
    "rupayi",
    "rupaayi",
    "రూపాయలు",
    "రూపాయి",
    "రూపాయిలు",
    "rupaya",
    "rupaye",
}
PER_WORDS = {"per", "each", "/", "ki", "ku", "కి", "కు", "oka"}  # "kilo ki 40"
RATE_WORDS = {"rate", "price", "dhara", "dara", "ధర", "rete", "at", "@"}
TOTAL_WORDS = {"total", "mottham", "motham", "మొత్తం", "altogether"}

# --- intents ----------------------------------------------------------------------

CORRECTION_WORDS = {
    "change",
    "make",
    "correct",
    "actually",
    "update",
    "instead",
    "cheyyi",
    "cheyi",
    "chey",
    "marchu",
    "maarchu",
    "kaadu",
    "kadu",
    "చెయ్యి",
    "చేయి",
    "మార్చు",
    "కాదు",
    "set",
}
ADD_MORE_WORDS = {
    "more",
    "another",
    "extra",
    "add",
    "plus",
    "inko",
    "inkoka",
    "marinta",
    "ఇంకో",
    "ఇంకొక",
    "మరింత",
}
REMOVE_WORDS = {
    "remove",
    "delete",
    "cancel item",
    "teeseyi",
    "teesey",
    "tisey",
    "teeyi",
    "vaddu",
    "వద్దు",
    "తీసెయ్యి",
    "తీసేయ్",
    "తీసెయ్",
    "తీసేయి",
    "తీసెయి",
    "తీసేయండి",
    "తీసెయ్యండి",
    "teeseyandi",
    "teesei",
    "drop",
}
CONFIRM_WORDS = {
    "confirm",
    "confirmed",
    "save",
    "done",
    "ok",
    "okay",
    "finish",
    "sari",
    "saripoyindi",
    "ayyindi",
    "aipoyindi",
    "సరే",
    "అయ్యింది",
    "అయిపోయింది",
    "సేవ్",
    "కన్ఫర్మ్",
}
CANCEL_WORDS = {
    "cancel",
    "clear",
    "reset",
    "radhu",
    "raddu",
    "రద్దు",
    "clear bill",
    "new bill",
    "kotha bill",
    "కొత్త బిల్లు",
    "remove all",
    "remove everything",
    "delete all",
    "clear all",
    "anni teeseyi",
    "అన్నీ తీసేయి",
    "అన్ని తీసేయి",
}

PAYMENT_WORDS: dict[str, str] = {
    "cash": "cash",
    "nagadu": "cash",
    "నగదు": "cash",
    "క్యాష్": "cash",
    "upi": "upi",
    "phonepe": "upi",
    "gpay": "upi",
    "googlepay": "upi",
    "paytm": "upi",
    "online": "upi",
    "scan": "upi",
    "యూపీఐ": "upi",
    "ఫోన్‌పే": "upi",
    "credit": "credit",
    "udhaar": "credit",
    "udhar": "credit",
    "appu": "credit",
    "baaki": "credit",
    "baki": "credit",
    "అప్పు": "credit",
    "బాకీ": "credit",
}

SALES_WORDS = {
    "sell",
    "sold",
    "sales",
    "sale",
    "selling",
    "ammanu",
    "amma",
    "ammakam",
    "ammakalu",
    "ammina",
    "ammanu?",
    "business",
    "collection",
    "earned",
    "అమ్మాను",
    "అమ్మకం",
    "అమ్మకాలు",
    "అమ్మిన",
    "బిజినెస్",
    "వ్యాపారం",
}
SHOW_WORDS = {"show", "list", "chupinchu", "chupi", "choopinchu", "చూపించు", "చూపు"}
BILL_WORDS = {"bill", "bills", "billulu", "బిల్లు", "బిల్లులు"}
HOW_MUCH_WORDS = {"how", "much", "many", "entha", "enni", "ఎంత", "ఎన్ని", "what"}
TODAY_WORDS = {"today", "today's", "ivala", "ivvala", "eeroju", "ee roju", "ఈరోజు", "ఇవాళ", "ఈ రోజు"}
YESTERDAY_WORDS = {"yesterday", "yesterday's", "ninna", "నిన్న"}
# "read the bill back": alone, or with a how-much word and total/bill
REPEAT_WORDS = {"repeat", "again", "malli", "malla", "మళ్ళీ", "మళ్లీ", "chadavu", "చదువు"}

FILLER_WORDS = {
    "of",
    "the",
    "and",
    "with",
    "for",
    "is",
    "are",
    "to",
    "inka",
    "mariyu",
    "ఇంకా",
    "మరియు",
    "please",
    "kavali",
    "kaavali",
    "కావాలి",
    "ivvu",
    "ఇవ్వు",
    "anna",
    "amma garu",
    "garu",
    "sir",
    "madam",
    "today",
    "ivala",
}

# --- how Telugu-mode speech recognition writes English words ----------------------
# With language te-IN, English words a vendor uses ("onion", "half", "rupees") can
# come back in Telugu script. Add spellings seen in real transcripts here.

STT_ITEM_ALIASES: dict[str, tuple[str, ...]] = {
    "tomato": ("టొమాటోస్", "టమాటాలు"),
    "onion": ("ఆనియన్", "ఆనియన్స్"),
    "potato": ("పొటాటో", "పొటాటోస్"),
    "brinjal": ("బ్రింజాల్",),
    "ginger": ("జింజర్",),
    "garlic": ("గార్లిక్",),
    "lemon": ("లెమన్", "లెమన్స్"),
    "coriander": ("కొరియాండర్",),
    "beans": ("బీన్",),
}
UNIT_WORDS.update({"గ్రామ్": Unit.G, "గ్రామ్స్": Unit.G, "కిలోస్": Unit.KG, "కేజీస్": Unit.KG})
RUPEE_WORDS.update({"రూపీస్", "రుపీస్", "రూపీ"})
PER_WORDS.add("పర్")
TOTAL_WORDS.add("టోటల్")
CONFIRM_WORDS.update({"ఓకే", "డన్"})
CANCEL_WORDS.update({"క్యాన్సిల్", "క్లియర్"})
SALES_WORDS.update({"సేల్స్", "సేల్", "కలెక్షన్"})
TODAY_WORDS.add("టుడే")
HALF_WORDS.add("హాఫ్")
QUARTER_WORDS.add("క్వార్టర్")
