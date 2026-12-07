// api/parse-expense.js
//
// Funzione serverless per Vercel: riceve una frase in linguaggio naturale
// (es. dettata a voce nella PWA "Spese Mensili") e restituisce i campi
// della spesa già pronti per il form.
//
// La chiave Gemini resta qui, nelle variabili d'ambiente di Vercel, e non
// raggiunge mai il telefono.
//
// Variabili d'ambiente da impostare su Vercel:
//   GEMINI_API_KEY   (obbligatoria) la chiave dell'API Gemini
//   APP_TOKEN        (consigliata)  parola segreta condivisa con la PWA;
//                                   se impostata, le richieste senza di essa
//                                   vengono rifiutate
//   ALLOWED_ORIGIN   (consigliata)  origine autorizzata, es.
//                                   https://tuonome.github.io
//                                   (più origini separate da virgola)
//   GEMINI_MODEL     (facoltativa)  nome del modello; default qui sotto

const DEFAULT_MODEL = "gemini-3.8-flash";
const MAX_TEXT_LENGTH = 500;
const MAX_CATEGORIES = 40;

// Schema della risposta: Gemini è vincolato a restituire esattamente questi
// campi, così la PWA non deve interpretare testo libero.
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    amount: { type: "number", nullable: true },
    date: { type: "string", nullable: true },
    category: { type: "string", nullable: true },
    description: { type: "string", nullable: true },
    notes: { type: "string", nullable: true }
  },
  required: ["amount", "date", "category", "description"],
  propertyOrdering: ["amount", "date", "category", "description", "notes"]
};

function buildInstruction(today, categories) {
  return [
    "Sei un estrattore di dati per un'app personale di spese, in italiano.",
    "Ricevi una frase dettata a voce o scritta e restituisci i campi della spesa.",
    `Oggi è ${today} (formato AAAA-MM-GG).`,
    "",
    "Regole:",
    "- amount: solo il numero in euro, con il punto come separatore decimale.",
    '  "ventitré e cinquanta", "23,50", "23 e 50" valgono tutti 23.50.',
    "  Se l'importo non è deducibile con certezza, metti null.",
    "- date: formato AAAA-MM-GG. Risolvi le espressioni relative rispetto a oggi",
    '  ("oggi", "ieri", "l\'altro ieri", "lunedì scorso", "il 5"). Se non è',
    "  indicata alcuna data, usa la data di oggi.",
    "- category: scegli ESATTAMENTE una voce dall'elenco categorie fornito,",
    "  copiandola carattere per carattere. Se nessuna è chiaramente adatta,",
    "  metti null: è preferibile lasciare vuoto piuttosto che indovinare.",
    "- description: da 1 a 4 parole, iniziale maiuscola, senza importo né data",
    '  (es. "Benzina", "Pizza con amici", "Bolletta luce").',
    "- notes: eventuale dettaglio in più detto dall'utente e non riconducibile",
    "  agli altri campi; altrimenti null.",
    "",
    "Categorie disponibili:",
    categories.map(category => `- ${category}`).join("\n")
  ].join("\n");
}

// Confronto tolerante: le origini si confrontano senza barra finale e
// ignorando maiuscole/minuscole, perché il browser invia sempre l'host in
// minuscolo e senza barra, mentre nella variabile è facile scriverlo
// diversamente. Resta un confronto esatto sul dominio: nessun carattere jolly.
function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "").toLowerCase();
}

function applyCors(req, res) {
  const allowed = String(process.env.ALLOWED_ORIGIN || "")
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);
  const origin = req.headers.origin || "";
  const normalized = normalizeOrigin(origin);

  // I permessi CORS vengono inviati SEMPRE, anche quando l'origine non è
  // autorizzata: così il browser lascia leggere il messaggio di errore
  // all'app, invece di mostrare un generico "impossibile contattare".
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-App-Token");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");

  if (!allowed.length) {
    // Nessuna origine configurata: si accetta qualunque chiamante.
    // Imposta ALLOWED_ORIGIN su Vercel per restringere.
    res.setHeader("Access-Control-Allow-Origin", origin || "*");
    return { ok: true, origin, allowed };
  }

  res.setHeader("Access-Control-Allow-Origin", origin || "*");
  return { ok: allowed.includes(normalized), origin, allowed };
}

export default async function handler(req, res) {
  const cors = applyCors(req, res);

  // Il preflight riceve sempre via libera: l'eventuale rifiuto avviene sulla
  // richiesta vera, dove può essere spiegato in modo leggibile dall'app.
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  if (!cors.ok) {
    console.warn("Origine rifiutata:", JSON.stringify({ ricevuta: cors.origin, ammesse: cors.allowed }));
    res.status(403).json({
      error: "Origine non autorizzata.",
      originRicevuta: cors.origin || "(nessuna origine inviata)",
      originAmmesse: cors.allowed,
      suggerimento: "Copia il valore di originRicevuta dentro ALLOWED_ORIGIN su Vercel, poi fai Redeploy."
    });
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Usa POST." });
    return;
  }

  const expectedToken = process.env.APP_TOKEN;
  if (expectedToken && req.headers["x-app-token"] !== expectedToken) {
    res.status(401).json({ error: "Token non valido." });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: "GEMINI_API_KEY non configurata su Vercel." });
    return;
  }

  // Il body può arrivare già come oggetto (Vercel lo fa di suo) o come stringa.
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ error: "Body non valido." });
      return;
    }
  }
  body = body || {};

  const text = String(body.text || "").trim().slice(0, MAX_TEXT_LENGTH);
  if (!text) {
    res.status(400).json({ error: "Nessun testo da interpretare." });
    return;
  }

  const categories = Array.isArray(body.categories)
    ? body.categories.map(c => String(c).slice(0, 60)).filter(Boolean).slice(0, MAX_CATEGORIES)
    : [];
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(body.today || ""))
    ? body.today
    : new Date().toISOString().slice(0, 10);

  const configuredModel = String(process.env.GEMINI_MODEL || "").trim();
  const model = configuredModel || DEFAULT_MODEL;
  const thinkingSetting = String(process.env.GEMINI_THINKING || "MINIMAL").trim();
  const thinkingLevel = thinkingSetting.toLowerCase() === "off" ? null : thinkingSetting.toUpperCase();
  const modelSource = configuredModel
    ? "da GEMINI_MODEL"
    : "PREDEFINITO: GEMINI_MODEL non risulta impostata (aggiungila su Vercel e fai Redeploy)";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  try {
    const geminiResponse = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(25000),
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildInstruction(today, categories) }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
          // I modelli recenti "ragionano" prima di rispondere: su un compito
          // di sola estrazione è tempo sprecato e fa scadere l'attesa.
          // Con GEMINI_THINKING=off il campo non viene inviato affatto
          // (serve per i modelli che non lo accettano: in tal caso Gemini
          // risponderebbe 400).
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {})
        }
      })
    });

    if (!geminiResponse.ok) {
      const detail = await geminiResponse.text();
      console.error("Errore Gemini:", geminiResponse.status, detail.slice(0, 500));
      res.status(502).json({
        error: `Gemini ha risposto ${geminiResponse.status} per il modello "${model}" (${modelSource}). Se è 404 il nome del modello non vale per questa chiave; se è 400 prova a impostare GEMINI_THINKING=off su Vercel, perché questo modello potrebbe non accettare il livello di ragionamento.`
      });
      return;
    }

    const payload = await geminiResponse.json();
    const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      res.status(502).json({ error: "Risposta vuota dal modello." });
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      res.status(502).json({ error: "Risposta del modello non leggibile." });
      return;
    }

    // Normalizzazione difensiva: la PWA riceve solo valori già validi.
    const amount = Number(parsed.amount);
    const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || ""));
    const category = categories.includes(parsed.category) ? parsed.category : null;

    res.status(200).json({
      amount: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null,
      date: dateValid ? parsed.date : today,
      category,
      description: parsed.description ? String(parsed.description).slice(0, 80) : "",
      notes: parsed.notes ? String(parsed.notes).slice(0, 200) : "",
      sourceText: text,
      originRicevuta: cors.origin || "(nessuna origine inviata)",
      modello: model,
      modelloOrigine: modelSource,
      ragionamento: thinkingLevel || "non inviato"
    });
  } catch (error) {
    console.error("Errore interno:", error);
    const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
    res.status(timedOut ? 504 : 500).json({
      error: timedOut
        ? `Gemini non ha risposto entro 25 secondi. Modello richiesto: "${model}" (${modelSource}).`
        : `Errore nell'interpretazione: ${String(error && error.message || error).slice(0, 200)}`
    });
  }
}
