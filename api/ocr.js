const MODELS = [
  'gemini-flash-latest',      // Primary: best accuracy & lowest tokens (gemini-3.8-flash, compact JSON, 0 thinking)
  'gemini-3.5-flash',         // Fallback 1: strong & compact JSON (gemini-3.6-flash, 0 thinking)
  'gemini-3.1-flash-lite',    // Fallback 2: low-cost lite (0 thinking)
  'gemini-3.5-flash-lite'     // Fallback 3: lite (no thinkingConfig)
];

const NO_THINKING_CONFIG_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest'
]);

const RETRYABLE_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

async function callGeminiWithFallback(apiKey, requestBody) {
  let lastError = null;

  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const baseGenConfig = requestBody.generationConfig || {};
    const modelBody = {
      ...requestBody,
      generationConfig: NO_THINKING_CONFIG_MODELS.has(model)
        ? { ...baseGenConfig }
        : { ...baseGenConfig, thinkingConfig: { thinkingBudget: 0 } }
    };

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(modelBody)
      });

      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        const parts = data.candidates?.[0]?.content?.parts || [];
        const text = parts
          .filter((p) => !p.thought && typeof p.text === 'string')
          .map((p) => p.text)
          .join('')
          .trim();

        return { text, model };
      }

      lastError = {
        status: response.status,
        model,
        message: data?.error?.message || response.statusText
      };
      console.error(`Gemini API error (${model}, ${response.status}):`, lastError.message);

      if (!RETRYABLE_STATUSES.has(response.status)) {
        break;
      }
    } catch (err) {
      lastError = { status: 500, model, message: err.message };
      console.error(`Gemini fetch error (${model}):`, err.message);
    }
  }

  const error = new Error(lastError?.message || 'Failed to process document with AI');
  error.status = lastError?.status || 500;
  throw error;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

    // Handle AI Buyer Short Name generation
    if (body.action === 'shortName') {
      const buyerName = String(body.buyerName || '').trim();
      if (!buyerName) {
        return res.status(200).json({ shortName: '' });
      }

      const existingBuyers = Array.isArray(body.existingBuyers) ? body.existingBuyers : [];
      const contextExamples = existingBuyers
        .filter((b) => b?.buyerName && b?.shortName)
        .slice(0, 50)
        .map((b) => `${b.buyerName} -> ${b.shortName}`)
        .join('\n');

      const promptText = `
You are an expert data assistant. Your task is to generate a short, uppercase abbreviation (Short Name) for a given Buyer Name.
Look at the following historical examples to understand the formatting pattern used in our database:

${contextExamples}

Based on this pattern, generate ONLY the short name for the following Buyer Name:
${buyerName}

Return ONLY the short name as a plain string without any extra text or quotes.
      `;

      const { text } = await callGeminiWithFallback(apiKey, {
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: { temperature: 0 }
      });

      return res.status(200).json({ shortName: text.replace(/["'`]/g, '').trim().toUpperCase() });
    }

    // Handle Purchase Order extraction
    const { fileData, mimeType, learnedRules = [] } = body;

    if (!fileData) {
      return res.status(400).json({ error: 'No file data provided' });
    }

    const rulesArray = Array.isArray(learnedRules) ? learnedRules : [];
    const rulesContext = rulesArray.length > 0
      ? `\nPAST USER CORRECTIONS (LEARNED RULES):\nThe following are manual corrections the user made to your past extractions. Pay very close attention to them.\n${JSON.stringify(rulesArray)}\n\nIf the current document is from the same buyer/retailer, YOU MUST deduce why the user made the correction (e.g. they prefer ETA instead of ETD) and apply that logic here to get it right.\n`
      : '';

    const promptText = `
You are an advanced Purchase Order (PO) Document Intelligence and Data Extraction Agent.
Your job is NOT simple OCR. You must intelligently understand the complete Purchase Order document, identify its structure, and understand the business meaning of every field.

Extract the following Purchase Order details from the provided document into a clean JSON object:
- buyerName (string)
- poDate (string, format YYYY-MM-DD)
- poNumber (string)
- deliveryAddress (string)
- retailerName (string)
- retailerCountry (string)
- exFactoryDate (string, format YYYY-MM-DD)
- onboardVesselDate (string, format YYYY-MM-DD)
- poAmount (string, the total order value or amount)

==================================================
CRITICAL RULE — DATES
==================================================
Ex-Factory Date is often related to the expected arrival date (ETA) relevant to the application's business process, NOT automatically ETD. Do not blindly assume Ex-Factory = ETD. Look at the whole document.
${rulesContext}

Return ONLY a valid minified single-line JSON object (no extra spaces/newlines) matching these keys. If a field is not found, leave it as an empty string "". Do not include markdown tags like \`\`\`json.
    `;

    const requestBody = {
      contents: [
        {
          parts: [
            { text: promptText },
            {
              inlineData: {
                mimeType: mimeType || 'application/pdf',
                data: fileData
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    };

    const { text } = await callGeminiWithFallback(apiKey, requestBody);
    const cleanedText = (text || '{}')
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim();

    const extractedJson = JSON.parse(cleanedText);
    return res.status(200).json(extractedJson);
  } catch (error) {
    console.error('OCR Error:', error.message);
    return res.status(error.status >= 400 && error.status < 600 ? error.status : 500).json({
      error: error.message || 'Internal server error during extraction'
    });
  }
}
