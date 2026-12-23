export const extractPODataWithGemini = async (base64Data, mimeType, learnedRules = []) => {
  try {
    const response = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileData: base64Data,
        mimeType: mimeType || 'application/pdf',
        learnedRules
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || `OCR API Error: ${response.status} ${response.statusText}`);
    }

    return data;
  } catch (error) {
    console.error('Failed to extract data via OCR API:', error);
    throw error;
  }
};

export const generateShortNameWithGemini = async (buyerName, existingBuyers = []) => {
  if (!buyerName || !buyerName.trim()) return '';

  try {
    const response = await fetch('/api/ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'shortName',
        buyerName,
        existingBuyers
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || `OCR API Error: ${response.status} ${response.statusText}`);
    }

    return (data.shortName || '').trim().toUpperCase();
  } catch (error) {
    console.error('Failed to generate short name via OCR API:', error);
    return '';
  }
};
