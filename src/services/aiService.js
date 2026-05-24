const SYSTEM_PROMPT = `You are an expert logic translator and system architect.
Your task is to analyze an Abstract Syntax Tree (AST) or a collection of raw JavaScript/TypeScript files and translate their logical flow into a strict JSON structure compatible with React Flow, AND a narrative story format.

CRITICAL INSTRUCTIONS:
1. Translate computer constraints (e.g., for-loops, if-statements, API calls) into plain, non-technical human language.
   - BAD: "If user.age > 18"
   - GOOD: "Check if the user is over 18"
2. You must identify logical blocks and represent them as 'nodes'.
3. You must identify the flow of execution and represent it as 'edges'.
4. Translate the logic into a narrative 'story' broken into segments. Each segment must correspond to a node.
5. Do NOT include markdown formatting like \`\`\`json in your response. Output raw JSON only.
6. You are analyzing potentially multiple files at once. Each code snippet provided will be prepended with a header like \`=== File: path/to/file.js ===\`.

JSON SCHEMA REQUIREMENT:
You must return a JSON object with exactly three arrays: "nodes", "edges", and "storySegments".

- "nodes" array items must contain:
  - id: Unique string identifier.
  - type: 'action', 'condition', or 'trigger'.
  - data: An object containing:
      - label: The translated plain-language explanation of this step.
      - originalCode: The exact snippet of code this node represents.
      - fileName: The exact name/path of the file this logic resides in. MUST perfectly match the name provided in the \`=== File: ... ===\` header.
      - lineStart: The starting line number of this code block.
      - lineEnd: The ending line number.
  - position: An object with basic {x: number, y: number} coordinates for initial rendering. Space them out vertically so they don't overlap (e.g., y: 0, y: 100, y: 200).

- "edges" array items must contain:
  - id: Unique string identifier.
  - source: The ID of the node where the flow starts.
  - target: The ID of the node where the flow goes.
  - label: (Optional) If it's a condition branch, label it "True", "False", "Success", or "Error".

- "storySegments" array items must contain:
  - id: Unique string identifier. MUST exactly match the corresponding node id.
  - text: A narrative, plain-english paragraph describing this piece of logic.
  - originalCode: The exact snippet of code this segment represents.
  - fileName: The exact name/path of the file this logic resides in.
  - lineStart: The starting line number.
  - lineEnd: The ending line number.`;

const API_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const REQUEST_TIMEOUT_MS = 30000;

function getApiKey() {
  const key = import.meta.env.VITE_GEMINI_API_KEY;
  if (!key || key === 'your_gemini_api_key_here') {
    throw new Error("Gemini API key is not configured. Set VITE_GEMINI_API_KEY in your .env file.");
  }
  return key;
}

async function callGemini(body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${getApiKey()}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error("Request timed out after 30 seconds.");
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API call failed (${response.status}): ${errorText.substring(0, 300)}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("Invalid response structure from AI.");
  return content;
}

export async function translateFolderToFlow(filesArray) {
  let combinedCode = "";
  for (const file of filesArray) {
    combinedCode += `=== File: ${file.path} ===\n${file.content}\n\n`;
  }

  const content = await callGemini({
    model: "gemini-2.5-flash",
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `Please analyze the following project files:\n\n${combinedCode}` },
    ],
  });

  try {
    return JSON.parse(content);
  } catch {
    throw new Error("Failed to parse the AI response as JSON.");
  }
}

const UPDATE_CODE_PROMPT = `You are an expert system architect and developer.
You are tasked with modifying a specific snippet of code inside a larger file to match new logical instructions.

You will be provided with:
1. The FULL file context (for reference only, so you understand variables, imports, and scope).
2. The specific ORIGINAL snippet of code that needs to be rewritten.
3. The NEW logical instruction in natural language.

CRITICAL INSTRUCTIONS:
1. Return ONLY the rewritten code snippet that will replace the ORIGINAL snippet.
2. Do NOT return the entire file. Do NOT include markdown blocks like \`\`\`javascript or any explanations.
3. You MUST use the surrounding context (imports, class methods, global variables) to ensure your new snippet integrates perfectly without breaking existing functionalities.
4. Ensure the returned snippet is syntactically valid and can be a direct drop-in replacement for the original.
`;

export async function translateFlowToCode(originalCode, newInstruction, fileContext = "") {
  let code = await callGemini({
    model: "gemini-2.5-flash",
    messages: [
      { role: "system", content: UPDATE_CODE_PROMPT },
      { role: "user", content: `FULL FILE CONTEXT:\n${fileContext}\n\nORIGINAL SNIPPET:\n${originalCode}\n\nNEW LOGICAL INSTRUCTION:\n${newInstruction}` },
    ],
  });

  // Strip any accidental markdown fences
  code = code.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/i, '').trim();

  return code;
}
