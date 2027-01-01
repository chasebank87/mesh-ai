import type { PluginSettings } from '../types';
import { SYSTEM_PROMPT_TEMPLATE } from '../constants/promptTemplates';

function chatUrl(base: string): URL {
  const invalid = new Error('Enter an HTTPS API root including its path, without credentials, query or /chat/completions.');
  if (!/^https:\/\//i.test(base) || /[\s?#\\]/.test(base)) throw invalid;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw invalid;
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (url.username || url.password || path.endsWith('/chat/completions')) throw invalid;
  url.pathname = path + '/chat/completions';
  return url;
}

// Desktop only. Node's HTTPS client never follows a redirect, including
// same-host redirects that could otherwise replay the note and bearer token.
function post(url: URL, key: string, body: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const https: typeof import('https') = require('https');
    const failed = () => reject(new Error('Connection failed. Check usage before trying again.'));
    const request = https.request(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    }, response => {
      response.on('error', failed);
      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        response.resume();
        reject(new Error(`Compatible endpoint returned HTTP ${status}`));
        return;
      }
      let data = '';
      response.setEncoding('utf8');
      response.on('data', part => { data += part; });
      response.on('end', () => resolve(data));
    });
    request.on('error', failed);
    const timer = setTimeout(() => request.destroy(new Error('Timeout')), 120000);
    request.on('close', () => clearTimeout(timer));
    request.end(body);
  });
}

export class CompatibleProvider {
  private key = '';
  private base = '';

  constructor(private settings: () => PluginSettings) {}

  // The token lives only in this plugin instance, outside synced vault settings.
  setKey(value: string) {
    this.base = this.settings().compatibleBaseUrl;
    this.key = value.trim();
  }

  ready(): boolean {
    const settings = this.settings();
    return !!this.key && this.base === settings.compatibleBaseUrl && !!settings.providerModels.compatible?.[0];
  }

  async getAvailableModels(): Promise<string[]> {
    // An internal gateway may restrict model listing.
    return this.settings().providerModels.compatible ?? [];
  }

  async generateResponse(prompt: string, onUpdate?: (partial: string) => void): Promise<string> {
    const settings = this.settings();
    const url = chatUrl(settings.compatibleBaseUrl);
    if (!this.ready() || !/^[!-~]+$/.test(this.key)) {
      throw new Error('Set the model and enter a key for this endpoint in Mesh AI settings.');
    }
    const raw = await post(url, this.key, JSON.stringify({
      model: settings.providerModels.compatible[0],
      messages: [
        { role: 'system', content: SYSTEM_PROMPT_TEMPLATE },
        { role: 'user', content: prompt }
      ],
      stream: false
    }));
    let choice;
    try {
      choice = JSON.parse(raw)?.choices?.[0];
    } catch {
      throw new Error('Expected a Chat Completions JSON response.');
    }
    const answer = choice?.message?.content;
    if (typeof answer !== 'string' || !answer.trim() || (choice.finish_reason && choice.finish_reason !== 'stop')) {
      throw new Error('Missing or incomplete assistant content.');
    }
    onUpdate?.(answer);
    return answer;
  }
}
