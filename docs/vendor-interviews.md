# Vendor interviews: do these before polishing the demo

Talk to **at least 3 to 5 Telugu-speaking vegetable vendors**, at their stalls, during
a quiet hour. Watch a few real sales before asking anything. Ask permission before
recording anyone, and don't record customers.

The goal is to find out whether voice billing helps at all, and what the real pain is.
It might not be calculation: it could be remembering prices, bargaining, or credit.

## Watch (5 to 10 sales)

- How is each bill worked out: in the head, a calculator, a phone?
- How long does a 3-item bill take? Time it.
- Mistakes or re-checks? Customers changing quantities mid-sale?
- Is anything written down? When? Where?
- Noise level, and whether the vendor's hands are free (weighing, bagging).

## Ask

1. How do you work out the price of a mixed order?
2. How do you remember today's prices? How often do they change in a day?
3. Do you keep a notebook of daily sales? What's in it? Show me one page, if you're comfortable.
4. What happens when a customer changes the quantity?
5. Do customers buy on credit (appu/baaki)? How do you track it?
6. What is the most annoying part of selling and keeping accounts?
7. **Would you speak to a phone while selling, or would it slow you down?** When would you use it: busy times, quiet times, end of day?
8. Which phone do you use? Is there mobile data at the stall?

## Language checks (record a few utterances, with consent)

Ask them to say these the way they would to a customer or helper, and write down
**exactly** what they say:

- 2 kg tomatoes at ₹40 a kilo
- One and a half kilos; half a kilo; a quarter kilo; 750 grams
- 35, 45, 120 (as prices)
- A bunch of coriander; 5 lemons; a dozen
- "Change it to 1½ kilos", "take out the onions", "that's it, done"
- "How much did I sell today?"

Then check `mandimate/vocab.py` against what you heard:

- [ ] Vegetable names they actually use (including Hindi/English names like "aloo", "tomato")
- [ ] Number words, especially fractions: ara, pavu, mukkal, -nnara
- [ ] Does "**tomato ara kilo 40**" mean ₹40 per kilo (₹20) or ₹40 for the half kilo? MandiMate assumes per kilo. This matters.
- [ ] Words for "change", "remove", "done", "credit"
- [ ] Do the Telugu replies sound natural? (`mandimate/assistant.py`)

## Write up (one page per vendor)

Stall, location, typical bill size, current method, measured billing time, the biggest
pain in their words, whether they'd use voice, and every phrase they used that
MandiMate didn't understand. Add those phrases to `tests/data/holdout.yaml` **before**
changing the parser.
