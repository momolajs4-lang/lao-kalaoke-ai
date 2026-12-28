const MAX_INPUT_LENGTH = 3000;
const REQUEST_TIMEOUT_MS = 30000;

function sendError(res, status, message) {
  return res.status(status).json({ error: message });
}

function parseBody(body) {
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    return JSON.parse(body.toString());
  }
  return body;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    if (!process.env.GEMINI_API_KEY) {
      return sendError(res, 503, 'AI service is not configured.');
    }
    return res.status(200).json({ available: true });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendError(res, 405, 'Only GET and POST requests are supported.');
  }

  if (!process.env.GEMINI_API_KEY) {
    return sendError(res, 500, 'AI service is not configured. Set GEMINI_API_KEY in the server environment.');
  }

  let body;
  try {
    body = parseBody(req.body);
  } catch {
    return sendError(res, 400, 'Request body must be valid JSON.');
  }

  const { text, direction, style } = body || {};
  if (typeof text !== 'string' || !text.trim()) {
    return sendError(res, 400, 'Please provide text to translate.');
  }
  if (text.length > MAX_INPUT_LENGTH) {
    return sendError(res, 413, `Text must be ${MAX_INPUT_LENGTH} characters or fewer.`);
  }
  if (!['lao-to-karaoke', 'karaoke-to-lao'].includes(direction)) {
    return sendError(res, 400, 'Direction must be lao-to-karaoke or karaoke-to-lao.');
  }
  if (!['chat', 'moh'].includes(style)) {
    return sendError(res, 400, 'Style must be chat or moh.');
  }

  const task = direction === 'lao-to-karaoke'
    ? 'Convert Lao script to readable Lao karaoke romanization.'
    : 'Decode Lao karaoke romanization and chat abbreviations into Lao script.';
  const styleDescription = style === 'chat'
    ? 'Use casual chat-style karaoke spelling.'
    : 'Use standard MoH-style karaoke romanization.';
  const prompt = [
    task,
    styleDescription,
    'Understand the whole sentence before choosing word boundaries or spellings. Use context to resolve homophones and similar spellings, and recognize Lao dialect, slang, and common online abbreviations.',
    'For karaoke-to-Lao, recognize chat spellings fan=ແຟນ, thi/thy=ທີ່, soud/sud=ສຸດ, thy soud=ທີ່ສຸດ, nh/nai/ny=ໃນ, huk/hux=ຮັກ, jao/chao=ເຈົ້າ, khoi/k=ຂ້ອຍ, kh=ເຂົາ, khn=ຄົນ, hn/hian=ຮຽນ, h hn=ໂຮງຮຽນ, wah/wa=ຫວາ, nhux=ໜ້າຮັກ, br=ບໍ່, bc=ເບາະ, mg=ມຶງ, lei=ເລີຍ, lerk=ເລີກ, nc=ເນາະ, and ph=ເພິ່ນ.',
    'Before a final consonant, ou commonly represents short ຸ (soud=ສຸດ, boun=ບຸນ, khoun=ຄຸນ); choose ເຂົ້າ or ເຂົາ for khao according to sentence context.',
    'For Lao-to-karaoke in chat style, spell ຮຽນ as hn, ໂຮງຮຽນ as h hn, ຫວາ as wah, ໃນ as nh, ເຂົາ as kh, and the other listed chat forms as specified.',
    'For MoH romanization, preserve Lao vowel forms: ະ/ັ=a, າ=a, ິ/ີ=i, ຶ/ື=ue, ຸ/ູ=ou, ເ-ົາ=ao, ເ-ືອ=uea, ົວ=oua, ຽ=ia, ໄ-/ໃ-=ai, ຳ=am. Chat finals are k,d,b,ng,n,m,y,w for ກ,ດ,ບ,ງ,ນ,ມ,ຍ,ວ; MoH finals are k,t,p,ng,n,m,i,o respectively. Do not treat the vowel mark ໍ as a tone mark.',
    'Return exactly one JSON object with string fields: result, meaning, segmentedLao, notes.',
    'result is the requested conversion, with natural readable spacing. For Lao input, use word-level spacing in the karaoke output. For karaoke input, produce naturally spaced Lao script and expand omitted words only when the context makes them clear.',
    'meaning is a concise explanation in Thai. segmentedLao is the original or reconstructed Lao sentence with natural word boundaries. notes is a concise Thai explanation of slang, contextual choices, and inferred words; explicitly mention uncertainty and do not invent missing meaning.',
    'If the input is ambiguous, choose the most likely contextual reading and explain alternatives briefly in notes. Preserve the user’s intended tone.'
  ].join(' ');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const geminiResponse = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify({ text: text.trim(), direction, style }) }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                result: { type: 'STRING' },
                meaning: { type: 'STRING' },
                segmentedLao: { type: 'STRING' },
                notes: { type: 'STRING' }
              },
              required: ['result', 'meaning', 'segmentedLao', 'notes'],
              propertyOrdering: ['result', 'meaning', 'segmentedLao', 'notes']
            },
            maxOutputTokens: 512,
            temperature: 0.2
          }
        }),
        signal: controller.signal
      }
    );

    if (!geminiResponse.ok) {
      console.error('Gemini request failed with status:', geminiResponse.status);
      if (geminiResponse.status === 429) {
        return sendError(res, 503, 'AI is busy. Please try again shortly.');
      }
      return sendError(res, 502, 'The AI service could not process this request.');
    }

    const data = await geminiResponse.json();
    const generatedText = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || '')
      .join('');
    if (!generatedText) {
      return sendError(res, 502, 'The AI service returned an empty response.');
    }

    let result;
    try {
      result = JSON.parse(generatedText);
    } catch {
      return sendError(res, 502, 'The AI service returned an invalid response.');
    }

    const fields = ['result', 'meaning', 'segmentedLao', 'notes'];
    if (!fields.every(field => typeof result[field] === 'string')) {
      return sendError(res, 502, 'The AI service returned an incomplete response.');
    }
    return res.status(200).json(result);
  } catch (error) {
    if (error.name === 'AbortError') {
      return sendError(res, 504, 'The AI request timed out. Please try again.');
    }
    console.error('AI translation request failed:', error.message);
    return sendError(res, 502, 'Unable to reach the AI service. Please try again.');
  } finally {
    clearTimeout(timeout);
  }
}
