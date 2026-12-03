// AI promotional caption generation (Cloudflare Workers AI).
// Hard rule: the model may ONLY use facts supplied by the author.

export const ANGLES = [
  'storytelling',
  'benefits',
  'recommendation',
  'question',
  'special-features',
];

const ANGLE_BRIEF = {
  storytelling:
    'Open with a short, vivid scene or moment that pulls the reader in, then connect it to why this book matters.',
  benefits:
    'Lead with the concrete outcomes a reader gets from this book. Focus on value and transformation.',
  recommendation:
    'Write like a warm personal recommendation to a friend who fits the target audience. Be specific about who it is for.',
  question:
    'Open with a genuine, curiosity-sparking question aimed at the target audience, then answer it with the book.',
  'special-features':
    'Highlight what makes this book stand out — its angle, structure, or the way it is written.',
};

const SYSTEM = `You are a professional social media copywriter for independent authors.
You write Facebook posts that promote books.

STRICT RULES:
- Use ONLY the facts given in the book brief. Never invent plot points, characters, awards, reviews, sales figures, page counts, prices, discounts, or author credentials.
- If a detail was not provided, do not mention it at all.
- Never claim the book is a bestseller, "must-read of the year", or that it has reviews.
- Write in first person as the author, or in a warm third person. Never pretend to be a customer.
- Keep it 90-160 words. Short paragraphs. Emojis are allowed but use at most 4.
- End with a natural call to action that points to the purchase link.
- Add 3-6 relevant hashtags at the very end.
- Do not wrap the post in quotation marks. Do not add headings or labels.`;

function brief(book) {
  const lines = [
    `Title: ${book.title}`,
    `Description: ${book.description}`,
  ];
  if (book.audience) lines.push(`Target audience: ${book.audience}`);
  if (book.category) lines.push(`Category: ${book.category}`);
  lines.push(`Purchase link: ${book.amazon_url}`);
  return lines.join('\n');
}

function pickAngle(book, previousAngles = []) {
  const unused = ANGLES.filter((a) => !previousAngles.includes(a));
  const pool = unused.length ? unused : ANGLES;
  return pool[Math.floor(Math.random() * pool.length)];
}

function ensureLink(caption, url) {
  if (!caption) return caption;
  return caption.includes(url) ? caption : `${caption.trim()}\n\n👉 Get your copy: ${url}`;
}

function clean(text) {
  return String(text || '')
    .replace(/^```[a-z]*\n?/i, '')
    .replace(/```$/g, '')
    .replace(/^["'“]|["'”]$/g, '')
    .trim();
}

// Deterministic fallback that still only uses author-supplied facts.
function fallbackCaption(book, angle) {
  const who = book.audience ? ` If you are ${book.audience.toLowerCase()}, this one is for you.` : '';
  const cat = book.category ? ` #${book.category.replace(/[^a-zA-Z0-9]/g, '')}` : '';
  const openers = {
    storytelling: `Some books find you at exactly the right moment. ${book.title} might be one of them.`,
    benefits: `Looking for something that actually helps? ${book.title} was written with that in mind.`,
    recommendation: `A recommendation for you today: ${book.title}.`,
    question: `What would change for you if you finally had the right guide? ${book.title} is my answer to that.`,
    'special-features': `Here is what makes ${book.title} different from the rest.`,
  };
  return `${openers[angle] || openers.benefits}

${book.description}${who}

👉 Get your copy: ${book.amazon_url}

#books #reading #booklover #indieauthor${cat}`;
}

export async function generateCaption(env, book, settings, previousAngles = []) {
  const angle = pickAngle(book, previousAngles);
  const model = settings?.ai_model || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

  const userPrompt = `Write one Facebook promotional post for this book.

BOOK BRIEF
${brief(book)}

PROMOTIONAL ANGLE: ${angle}
${ANGLE_BRIEF[angle]}

The post must include the purchase link exactly as given: ${book.amazon_url}`;

  try {
    const res = await env.AI.run(model, {
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: userPrompt },
      ],
      max_tokens: 500,
      temperature: 0.95,
    });
    let text = clean(res?.response || '');
    if (text.length < 40) throw new Error('AI returned an empty caption');
    text = ensureLink(text, book.amazon_url);
    return { caption: text, angle, source: 'ai' };
  } catch (err) {
    // Keep the app working even if the AI quota is exhausted.
    return {
      caption: ensureLink(fallbackCaption(book, angle), book.amazon_url),
      angle,
      source: 'fallback',
      warning: `AI unavailable (${err.message}). Used a template caption built only from your book details.`,
    };
  }
}
