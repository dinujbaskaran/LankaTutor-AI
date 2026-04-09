/* tslint:disable */
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {GoogleGenAI, LiveServerMessage, Modality, Session} from '@google/genai';
import {LitElement, css, html} from 'lit';
import {unsafeHTML} from 'lit/directives/unsafe-html.js';
import {customElement, state, query} from 'lit/decorators.js';
import {createBlob, decode, decodeAudioData} from './utils';
import {marked} from 'marked';
import katex from 'katex';
import './visual-3d';

interface Message {
  role: 'user' | 'model';
  text: string;
  isAudio?: boolean;
}

@customElement('gdm-live-audio')
export class GdmLiveAudio extends LitElement {
  @state() isRecording = false;
  @state() status = '';
  @state() error = '';
  @state() messages: Message[] = [
    { role: 'model', text: 'Hello! I am your LankaTutor AI. How can I help you with your O/L or A/L studies today? I can help with Combined Maths, Physics, Chemistry, and Biology.' }
  ];
  @state() isProcessing = false;

  @query('#textInput') textInput!: HTMLInputElement;
  @query('#chatScroll') chatScroll!: HTMLDivElement;

  firstUpdated() {
    if (this.chatScroll) {
      this.chatScroll.scrollTop = this.chatScroll.scrollHeight;
    }
  }

  private client: GoogleGenAI;
  private session: Session;
  private inputAudioContext = new (window.AudioContext ||
    window.webkitAudioContext)({sampleRate: 16000});
  private outputAudioContext = new (window.AudioContext ||
    window.webkitAudioContext)({sampleRate: 24000});
  @state() inputNode = this.inputAudioContext.createGain();
  @state() outputNode = this.outputAudioContext.createGain();
  private nextStartTime = 0;
  private mediaStream: MediaStream;
  private sourceNode: AudioBufferSourceNode;
  private scriptProcessorNode: ScriptProcessorNode;
  private sources = new Set<AudioBufferSourceNode>();

  static styles = css`
    :host {
      display: block;
      width: 100%;
      height: 100vh;
      overflow: hidden;
      position: relative;
    }

    .app-container {
      display: flex;
      flex-direction: column;
      height: 100%;
      max-width: 1200px;
      margin: 0 auto;
      position: relative;
      z-index: 10;
    }

    header {
      padding: 1rem 2rem;
      background: rgba(255, 255, 255, 0.8);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .logo {
      font-size: 1.5rem;
      font-weight: 700;
      color: #2563eb;
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }

    .chat-container {
      flex: 1;
      display: flex;
      flex-direction: column;
      padding: 1rem;
      overflow: hidden;
      gap: 1rem;
    }

    .messages {
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 1rem;
      padding: 1rem;
      mask-image: linear-gradient(to bottom, transparent, black 5%, black 95%, transparent);
    }

    .message {
      max-width: 80%;
      padding: 0.75rem 1rem;
      border-radius: 1rem;
      font-size: 0.95rem;
      line-height: 1.5;
    }

    .message.user {
      align-self: flex-end;
      background: #2563eb;
      color: white;
      border-bottom-right-radius: 0.25rem;
    }

    .message.model {
      align-self: flex-start;
      background: white;
      color: #1e293b;
      border-bottom-left-radius: 0.25rem;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
    }

    .input-area {
      padding: 1.5rem;
      background: rgba(255, 255, 255, 0.9);
      backdrop-filter: blur(8px);
      border-top: 1px solid #e2e8f0;
      display: flex;
      gap: 0.75rem;
      align-items: center;
    }

    input {
      flex: 1;
      padding: 0.75rem 1rem;
      border: 1px solid #cbd5e1;
      border-radius: 9999px;
      outline: none;
      font-size: 1rem;
      transition: border-color 0.2s;
    }

    input:focus {
      border-color: #2563eb;
    }

    .icon-button {
      background: #f1f5f9;
      border: none;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: all 0.2s;
      color: #475569;
    }

    .icon-button:hover {
      background: #e2e8f0;
      color: #1e293b;
    }

    .icon-button.primary {
      background: #2563eb;
      color: white;
    }

    .icon-button.primary:hover {
      background: #1d4ed8;
    }

    .icon-button.recording {
      background: #ef4444;
      color: white;
      animation: pulse 1.5s infinite;
    }

    @keyframes pulse {
      0% { transform: scale(1); }
      50% { transform: scale(1.1); }
      100% { transform: scale(1); }
    }

    .visuals-container {
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      z-index: 0;
      opacity: 0.3;
      pointer-events: none;
    }

    #status {
      font-size: 0.75rem;
      color: #64748b;
      text-align: center;
      padding: 0.25rem;
    }

    .markdown-body p:last-child {
      margin-bottom: 0;
    }
  `;

  constructor() {
    super();
    this.initClient();
  }

  private initAudio() {
    this.nextStartTime = this.outputAudioContext.currentTime;
  }

  private async initClient() {
    this.initAudio();

    this.client = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
    });

    this.outputNode.connect(this.outputAudioContext.destination);

    this.initSession();
  }

  private async initSession() {
    const model = 'gemini-3.1-flash-live-preview';

    try {
      this.session = await this.client.live.connect({
        model: model,
        callbacks: {
          onopen: () => {
            this.updateStatus('Connected');
          },
          onmessage: async (message: LiveServerMessage) => {
            const audio =
              message.serverContent?.modelTurn?.parts[0]?.inlineData;

            if (audio) {
              this.nextStartTime = Math.max(
                this.nextStartTime,
                this.outputAudioContext.currentTime,
              );

              const audioBuffer = await decodeAudioData(
                decode(audio.data),
                this.outputAudioContext,
                24000,
                1,
              );
              const source = this.outputAudioContext.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(this.outputNode);
              source.addEventListener('ended', () => {
                this.sources.delete(source);
              });

              source.start(this.nextStartTime);
              this.nextStartTime = this.nextStartTime + audioBuffer.duration;
              this.sources.add(source);
            }

            const text = message.serverContent?.modelTurn?.parts[0]?.text;
            if (text) {
              this.addMessage('model', text, true);
            }

            const interrupted = message.serverContent?.interrupted;
            if (interrupted) {
              for (const source of this.sources.values()) {
                source.stop();
                this.sources.delete(source);
              }
              this.nextStartTime = 0;
            }
          },
          onerror: (e: ErrorEvent) => {
            this.updateError(e.message);
          },
          onclose: (e: CloseEvent) => {
            this.updateStatus('Disconnected');
          },
        },
        config: {
          systemInstruction: "You are LankaTutor AI, an expert tutor for Sri Lankan O/L and A/L students. You specialize in Combined Maths, Physics, Chemistry, and Biology. Provide step-by-step solutions and explain concepts clearly. You can speak in English, Sinhala, or Tamil. Be encouraging and patient.",
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {prebuiltVoiceConfig: {voiceName: 'Puck'}},
          },
        },
      });
    } catch (e) {
      console.error(e);
    }
  }

  private addMessage(role: 'user' | 'model', text: string, isAudio = false) {
    this.messages = [...this.messages, { role, text, isAudio }];
    this.updateComplete.then(() => {
      if (this.chatScroll) {
        this.chatScroll.scrollTop = this.chatScroll.scrollHeight;
      }
    });
  }

  private async handleSend() {
    const text = this.textInput.value.trim();
    if (!text || this.isProcessing) return;

    this.textInput.value = '';
    this.addMessage('user', text);
    this.isProcessing = true;

    try {
      const response = await this.client.models.generateContent({
        model: 'gemini-3.1-pro-preview',
        contents: text,
        config: {
          systemInstruction: "You are LankaTutor AI, an expert tutor for Sri Lankan O/L and A/L students. You specialize in Combined Maths, Physics, Chemistry, and Biology. Provide step-by-step solutions and explain concepts clearly. Use Markdown and LaTeX for math/science notation. You can respond in English, Sinhala, or Tamil. Be encouraging and patient."
        }
      });

      if (response.text) {
        this.addMessage('model', response.text);
      }
    } catch (err) {
      console.error(err);
      this.updateError('Failed to get response');
    } finally {
      this.isProcessing = false;
    }
  }

  private handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      this.handleSend();
    }
  }

  private updateStatus(msg: string) {
    this.status = msg;
  }

  private updateError(msg: string) {
    this.error = msg;
  }

  private async startRecording() {
    if (this.isRecording) {
      return;
    }

    this.inputAudioContext.resume();
    this.updateStatus('Requesting microphone access...');

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });

      this.updateStatus('Microphone active');

      this.sourceNode = this.inputAudioContext.createMediaStreamSource(
        this.mediaStream,
      );
      this.sourceNode.connect(this.inputNode);

      const bufferSize = 256;
      this.scriptProcessorNode = this.inputAudioContext.createScriptProcessor(
        bufferSize,
        1,
        1,
      );

      this.scriptProcessorNode.onaudioprocess = (audioProcessingEvent) => {
        if (!this.isRecording) return;

        const inputBuffer = audioProcessingEvent.inputBuffer;
        const pcmData = inputBuffer.getChannelData(0);

        this.session.sendRealtimeInput({media: createBlob(pcmData)});
      };

      this.sourceNode.connect(this.scriptProcessorNode);
      this.scriptProcessorNode.connect(this.inputAudioContext.destination);

      this.isRecording = true;
      this.updateStatus('Listening...');
    } catch (err) {
      console.error('Error starting recording:', err);
      this.updateStatus(`Error: ${err.message}`);
      this.stopRecording();
    }
  }

  private stopRecording() {
    if (!this.isRecording && !this.mediaStream && !this.inputAudioContext)
      return;

    this.isRecording = false;

    if (this.scriptProcessorNode && this.sourceNode && this.inputAudioContext) {
      this.scriptProcessorNode.disconnect();
      this.sourceNode.disconnect();
    }

    this.scriptProcessorNode = null;
    this.sourceNode = null;

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }

    this.updateStatus('Ready');
  }

  private reset() {
    this.session?.close();
    this.initSession();
    this.messages = [
      { role: 'model', text: 'Session reset. How can I help you with your studies today?' }
    ];
    this.updateStatus('Session reset');
  }

  private renderMarkdown(text: string) {
    // Basic math rendering for $...$ and $$...$$
    let processedText = text;
    
    // Replace display math $$...$$
    processedText = processedText.replace(/\$\$(.*?)\$\$/gs, (_, math) => {
      try {
        return katex.renderToString(math, { displayMode: true, throwOnError: false });
      } catch (e) {
        return math;
      }
    });

    // Replace inline math $...$
    processedText = processedText.replace(/\$(.*?)\$/g, (_, math) => {
      try {
        return katex.renderToString(math, { displayMode: false, throwOnError: false });
      } catch (e) {
        return math;
      }
    });

    return unsafeHTML(marked.parse(processedText));
  }

  render() {
    return html`
      <div class="visuals-container">
        <gdm-live-audio-visuals-3d
          .inputNode=${this.inputNode}
          .outputNode=${this.outputNode}></gdm-live-audio-visuals-3d>
      </div>

      <div class="app-container">
        <header>
          <div class="logo">
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>
            LankaTutor AI
          </div>
          <div class="flex items-center gap-4">
            ${this.isRecording ? html`
              <div class="flex items-center gap-2 px-3 py-1 bg-red-100 text-red-600 rounded-full text-xs font-semibold animate-pulse">
                <div class="w-2 h-2 bg-red-600 rounded-full"></div>
                Voice Active
              </div>
            ` : ''}
            <div id="status" class="hidden md:block">${this.status} ${this.error ? `| Error: ${this.error}` : ''}</div>
            <button class="icon-button" @click=${this.reset} title="Reset Session">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
            </button>
          </div>
        </header>

        <div class="chat-container">
          <div class="messages" id="chatScroll">
            ${this.messages.map(m => html`
              <div class="message ${m.role}">
                <div class="markdown-body">
                  ${this.renderMarkdown(m.text)}
                </div>
              </div>
            `)}
            ${this.isProcessing ? html`
              <div class="message model">
                <div class="flex gap-1">
                  <span class="animate-bounce">.</span>
                  <span class="animate-bounce" style="animation-delay: 0.2s">.</span>
                  <span class="animate-bounce" style="animation-delay: 0.4s">.</span>
                </div>
              </div>
            ` : ''}
          </div>
        </div>

        <div class="input-area">
          <input 
            id="textInput" 
            type="text" 
            placeholder="Ask a question about Maths, Physics..." 
            @keydown=${this.handleKeyDown}
            ?disabled=${this.isProcessing}
          />
          <button class="icon-button primary" @click=${this.handleSend} ?disabled=${this.isProcessing}>
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
          </button>
          <button 
            class="icon-button ${this.isRecording ? 'recording' : ''}" 
            @click=${this.isRecording ? this.stopRecording : this.startRecording}
          >
            ${this.isRecording ? html`
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/></svg>
            ` : html`
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>
            `}
          </button>
        </div>
      </div>
    `;
  }
}
