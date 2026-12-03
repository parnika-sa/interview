/**
 * Utility functions for handling audio transcription and preventing short-window duplicates
 */

import { audioSourceDetector } from './audioSourceDetector';

export interface ChatMessage {
  id: string;
  text: string;
  timestamp: string;
  speaker: 'user' | 'system' | 'external';
  isInterim?: boolean;
}

export class TranscriptionManager {
  private recentTranscripts: Map<string, number> = new Map();
  private lastProcessedTime: number = 0;
  private readonly MIN_TIME_BETWEEN_ADDITIONS = 100; // ms - prevents missing fast consecutive chunks
  private readonly DUPLICATE_WINDOW_MS = 5000; // deduplicate identical text only within 5 seconds
  private readonly MIN_TEXT_LENGTH = 2;
  private messages: ChatMessage[] = [];

  /**
   * Processes a transcript and determines if it should be added
   */
  shouldAddTranscript(
    text: string,
    isFinal: boolean = true,
    speaker: 'user' | 'system' | 'external' = 'external'
  ): boolean {
    if (!text || text.trim().length < this.MIN_TEXT_LENGTH) {
      return false;
    }

    if (!isFinal) {
      return false;
    }

    const normalizedText = this.normalizeText(text);
    const now = Date.now();

    const previousSeenAt = this.recentTranscripts.get(normalizedText);
    if (previousSeenAt && now - previousSeenAt < this.DUPLICATE_WINDOW_MS) {
      return false;
    }

    if (now - this.lastProcessedTime < this.MIN_TIME_BETWEEN_ADDITIONS) {
      // Allow adding even within 100ms if normalized text is clearly distinct
      const lastMsg = this.messages[this.messages.length - 1];
      if (lastMsg && this.normalizeText(lastMsg.text) === normalizedText) {
        return false;
      }
    }

    this.recentTranscripts.set(normalizedText, now);
    this.lastProcessedTime = now;

    this.addMessage(text, speaker, isFinal);
    this.cleanupOldTranscripts(now);

    return true;
  }

  /**
   * Adds a message to the chat history
   */
  addMessage(
    text: string,
    speaker: 'user' | 'system' | 'external' = 'external',
    isFinal: boolean = true
  ): void {
    const message: ChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      text: text.trim(),
      timestamp: new Date().toISOString(),
      speaker,
      isInterim: !isFinal,
    };

    this.messages.push(message);

    if (this.messages.length > 100) {
      this.messages = this.messages.slice(-50);
    }
  }

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  detectSpeaker(
    audioSource: 'microphone' | 'system' | 'mixed',
    text?: string
  ): 'user' | 'system' | 'external' {
    if (text) {
      return audioSourceDetector.detectSpeaker(text, audioSource);
    }

    switch (audioSource) {
      case 'microphone':
        return 'external';
      case 'system':
        return 'system';
      case 'mixed':
      default:
        return 'external';
    }
  }

  private normalizeText(text: string): string {
    return text.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  private cleanupOldTranscripts(now: number): void {
    if (this.recentTranscripts.size > 100) {
      this.recentTranscripts.forEach((timestamp, key) => {
        if (now - timestamp > this.DUPLICATE_WINDOW_MS * 4) {
          this.recentTranscripts.delete(key);
        }
      });
    }
  }

  reset(): void {
    this.recentTranscripts.clear();
    this.lastProcessedTime = 0;
    this.messages = [];
  }

  formatWithTimestamp(text: string): string {
    const timestamp = new Date().toLocaleTimeString();
    return ` [${timestamp}] ${text}`;
  }
}

export const transcriptionManager = new TranscriptionManager();
