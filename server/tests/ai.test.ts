import { describe, expect, it, vi } from 'vitest';
import {
  classifyQuestionLocally,
  fallbackCommentary,
  fallbackInningsHighlights,
  generateBallCommentary,
} from '../src/ai';
import { computeInnings } from '../src/scorecard';
import type { Ball } from '../src/types';

describe('AI feature fallbacks', () => {
  it('classifies supported scorecard questions and refuses unrelated questions', () => {
    const players = ['Arjun Rao', 'Rohan Mehta'];

    expect(classifyQuestionLocally('Who is the top scorer?', players)).toEqual({ intent: 'top_scorer' });
    expect(classifyQuestionLocally('How many runs did Arjun Rao score?', players)).toEqual({
      intent: 'player_runs',
      player: 'Arjun Rao',
    });
    expect(classifyQuestionLocally('Who is currently batting?', players)).toEqual({ intent: 'current_batters' });
    expect(classifyQuestionLocally('Who is bowling right now?', players)).toEqual({ intent: 'current_bowler' });
    expect(classifyQuestionLocally('Who took the most wickets?', players)).toEqual({ intent: 'top_bowler' });
    expect(classifyQuestionLocally('What is the weather?', players)).toEqual({ intent: 'unsupported' });
  });

  it('builds commentary from the delivery facts when AI is unavailable', () => {
    const ball: Ball = {
      matchId: 'demo',
      seq: 1,
      innings: 1,
      over: 1,
      ballInOver: 1,
      batter: 'Arjun Rao',
      nonStriker: 'Rohan Mehta',
      bowler: 'Neeraj Sharma',
      runsBat: 4,
      extras: 0,
      extraType: null,
      isLegal: true,
      wicket: null,
      commentary: null,
      createdAt: new Date(0).toISOString(),
    };

    expect(fallbackCommentary(ball)).toContain('Arjun Rao');
    expect(fallbackCommentary(ball)).toContain('FOUR');
    expect(fallbackCommentary(ball)).toContain('Neeraj Sharma');
  });

  it('uses the configured Gemini OpenAI-compatible endpoint and model', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('GEMINI_MODEL', 'gemini-test-model');
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ commentary: 'A focused delivery.' }) } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    try {
      const ball: Ball = {
        matchId: 'demo',
        seq: 1,
        innings: 1,
        over: 1,
        ballInOver: 1,
        batter: 'Arjun Rao',
        nonStriker: 'Rohan Mehta',
        bowler: 'Neeraj Sharma',
        runsBat: 1,
        extras: 0,
        extraType: null,
        isLegal: true,
        wicket: null,
        commentary: null,
        createdAt: new Date(0).toISOString(),
      };

      await expect(generateBallCommentary(ball)).resolves.toBe('A focused delivery.');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer test-gemini-key' }),
          body: expect.stringContaining('"model":"gemini-test-model"'),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('creates three scorecard-grounded fallback innings highlights', () => {
    const scorecard = computeInnings(1, [{
      matchId: 'demo',
      seq: 1,
      innings: 1,
      over: 1,
      ballInOver: 1,
      batter: 'Arjun Rao',
      nonStriker: 'Rohan Mehta',
      bowler: 'Neeraj Sharma',
      runsBat: 4,
      extras: 0,
      extraType: null,
      isLegal: true,
      wicket: null,
      commentary: null,
      createdAt: new Date(0).toISOString(),
    }]);

    const highlights = fallbackInningsHighlights({ teamName: 'Mumbai Mavericks', scorecard });
    expect(highlights).toHaveLength(3);
    expect(highlights[0]).toContain('Mumbai Mavericks');
    expect(highlights[1]).toContain('Arjun Rao');
    expect(highlights[2]).toContain('Neeraj Sharma');
  });
});
