const MAX_INPUT_LENGTH = 3000;
const REQUEST_TIMEOUT_MS = 35000;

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

  const { text, direction, style, imageBase64, mimeType } = body || {};
  const hasImage = typeof imageBase64 === 'string' && imageBase64.length > 50;

  if (!hasImage && (typeof text !== 'string' || !text.trim())) {
    return sendError(res, 400, 'Please provide text or a chat screenshot to translate.');
  }
  if (typeof text === 'string' && text.length > MAX_INPUT_LENGTH) {
    return sendError(res, 413, `Text must be ${MAX_INPUT_LENGTH} characters or fewer.`);
  }
  if (!['lao-to-karaoke', 'karaoke-to-lao'].includes(direction)) {
    return sendError(res, 400, 'Direction must be lao-to-karaoke or karaoke-to-lao.');
  }

  const baseRules = [
    'You are an expert Lao language and Lao youth chat karaoke translator.',
    'FIRST: Always segment unspaced Lao sentences into proper words automatically based on sentence context (e.g., "ມາຫາແມ່" -> "ມາ ຫາ ແມ່", "ເຈົ້າເຮັດຫຍັງຢູ່" -> "ເຈົ້າ ເຮັດ ຫຍັງ ຢູ່"). Never drop middle words.',
    'CONSONANT MAPPING (Initials): ກ=k, ຂ=kh, ຄ=kh, ງ=ng, ຈ=j, ສ=s, ຊ=z, ຍ=y, ດ=d, ຕ=t, ຖ=th, ທ=th, ນ=n, ບ=b, ປ=p, ຜ=ph, ຝ=f, ພ=ph, ຟ=f, ມ=m, ຢ=y, ຣ=r, ລ=l, ວ=v, ຫ=h, ອ=o, ຮ=h, ໜ=n, ໝ=m.',
    'FINAL CONSONANT MAPPING: ກ=k, ງ=ng, ນ=n, ປ=p, ມ=m, ຍ=y, ວ=w/o (use d for ດ, b for ບ in chat).',
    'LAO YOUTH CHAT ABBREVIATIONS: h=ເຮັດ, y=ຫຍັງ, u=ຢູ່, d=ດີ/ເດີ້, br/b=ບໍ່, mg=ມຶງ, ku/k=ກູ, kh=ຂ້ອຍ/ຄື, j/jao=ເຈົ້າ, dh=ໃດ, ma=ມາ/ແມ່ນ, p=ໄປ, lw=ແລ້ວ.',
    'Also recognize common Lao chat spellings: fan=ແຟນ, thi/thy=ທີ່, soud/sud=ສຸດ, nh/nai/ny=ໃນ, huk/hux=ຮັກ, khn=ຄົນ, hn/hian=ຮຽນ, h hn=ໂຮງຮຽນ, wah/wa=ຫວາ, nhux=ໜ້າຮັກ, bc=ເບາະ, lei=ເລີຍ, lerk=ເລີກ, nc=ເນາະ, ph=ເພິ່ນ, sai=ໃສ, kin khao=ກິນເຂົ້າ.'
  ];

  let taskInstruction = '';
  if (hasImage) {
    taskInstruction = 'TASK (Chat Screenshot OCR + Translate to Lao): Read ALL Lao karaoke chat messages in the uploaded screenshot from top to bottom. Ignore phone status bar, time, battery, or keyboard UI. Translate every chat bubble accurately into natural Lao script (decoding youth abbreviations like h, y, u, d, br, b, mg, ku, kh, jao, dh, ma, p, lw). Format each message on a new line clearly (e.g., "- [ข้อความที่แปลเป็นลาว]"). Put the extracted karaoke text in segmentedLao and the full Lao translation in result.';
  } else if (direction === 'lao-to-karaoke') {
    taskInstruction = 'TASK (Lao to Karaoke): ALWAYS output in casual Lao youth chat style (ພິມລົມ). Apply the exact consonant mapping and youth abbreviations above (e.g., "ເຈົ້າເຮັດຫຍັງຢູ່" -> "jao h y u", "ມາຫາແມ່" -> "ma ha mae", "ມຶງຢູ່ໃສ" -> "mg u sai", "ກິນເຂົ້າແລ້ວບໍ່" -> "kin khao lw br").';
  } else {
    taskInstruction = 'TASK (Karaoke to Lao): Decode BOTH casual Lao youth chat karaoke (including abbreviations h, y, u, d, br, b, mg, ku, k, kh, j, jao, dh, ma, p, lw) AND formal MoH/BGN romanization into natural, accurate Lao script using full sentence context.';
  }

  const prompt = [
    ...baseRules,
    taskInstruction,
    'Return exactly one JSON object with string fields: result, meaning, segmentedLao, notes.',
    'result is the requested conversion. meaning is a concise summary in Lao. segmentedLao is the properly word-segmented Lao sentence (or extracted chat text for images). notes is a brief explanation in Lao of abbreviations or context.'
  ].join(' ');

  const userParts = hasImage
    ? [
        { text: 'Read the Lao karaoke chat messages in this screenshot and translate them into natural Lao script.' },
        { inlineData: { mimeType: mimeType || 'image/jpeg', data: imageBase64 } }
      ]
    : [{ text: JSON.stringify({ text: text.trim(), direction, style }) }];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
  const endpoint = ['https:/','generativelanguage.' + 'googleapis.com','v1beta', 'models', 'gemini-3.5-flash-lite:generateContent'].join('/'); )
    const geminiResponse = await fetch(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': process.env.GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt }] },
          contents: [{ role: 'user', parts: userParts }],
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
            maxOutputTokens: 1024,
            temperature: 0.1
          }
        }),
        signal: controller.signal
      }
    );

    if (!geminiResponse.ok) {
      console.error('Gemini request failed with status:', geminiResponse.status);
      if (geminiResponse.status === 429) {
        return sendError(res, 503, 'AI ກຳລັງເຮັດວຽກໜັກ ກະລຸນາລອງໃໝ່ອີກຄັ້ງ.');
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
      return sendError(res, 504, 'ການເຊື່ອມຕໍ່ AI ໃຊ້ເວລາດົນເກີນໄປ ກະລຸນາລອງໃໝ່.');
    }
    console.error('AI translation request failed:', error.message);
    return sendError(res, 502, 'Unable to reach the AI service. Please try again.');
  } finally {
    clearTimeout(timeout);
  }
}
