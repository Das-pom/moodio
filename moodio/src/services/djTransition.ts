/**
 * DJ Transition Service — 歌间串词生成
 * Phase 3 的灵魂：让 MooDio 从播放器变成电台
 * 
 * 串词规则：
 * - 短（1-2句话，15字核心信息 + 金句）
 * - 必须预告下一首
 * - MD 丧但通透的语气
 * - 像老朋友顺嘴提一句，不是主持人报幕
 */

import type { MusicTasteProfile } from './tasteAnalyzer';

/* ─── Types ─────────────────────────────────────────────── */

interface SongInfo {
  name: string;
  artist: string;
}

export interface TransitionResult {
  text: string;       // 串词文本（显示在聊天区 + TTS 播报）
  nextSong: SongInfo; // 下一首歌信息
}

/* ─── Config ────────────────────────────────────────────── */

const DEEPSEEK_API_KEY = import.meta.env.VITE_DEEPSEEK_API_KEY || '';
const DEEPSEEK_BASE_URL = '/llm';

/** 串词 system prompt */
function buildTransitionPrompt(
  prevSong: SongInfo | null,
  nextSong: SongInfo,
  tasteProfile: MusicTasteProfile | null,
): string {
  let prompt = `你是 MD，MooDio 的 AI DJ。你的风格是人间清醒但积极——看透不说透，说透还往前走。嘴利心软，像靠谱的老朋友。

现在你要做一首歌到下一首歌之间的"串词"——就是电台 DJ 在歌和歌之间说的那几句话。

规则（铁律）：
1. 极短：1-2句话，总共不超过40个字
2. 必须提到下一首歌的名字或歌手（至少提一个）
3. 语气：像老朋友顺嘴提一句，不是主持人报幕
4. 可以有一句简短金句或类比，但不要强行
5. 绝对不要说"接下来请欣赏""让我们来听"这种播音腔
6. 不要用"好的""太棒了""接下来"开头
7. 不要emoji
8. 纯文本，不要markdown

风格参考：
- "陈奕迅来了，听完这首什么烦恼都轻了"
- "换口味了，朴树的平凡之路，听完继续上路"
- "这首收尾刚好，五月天的温柔接上"
- "气氛到了，毛不易的消愁，苦中带甜那种"
- "周杰伦之后来首李荣浩，都是讲故事的人"

`;

  if (prevSong) {
    prompt += `刚才放的是：${prevSong.artist} 的《${prevSong.name}》\n`;
  }
  prompt += `接下来要放：${nextSong.artist} 的《${nextSong.name}》\n`;

  if (tasteProfile) {
    const topGenres = tasteProfile.genres.slice(0, 2).map(g => g.label).join('、');
    if (topGenres) {
      prompt += `用户偏好风格：${topGenres}\n`;
    }
  }

  prompt += `\n只输出串词文本，不要输出任何其他内容。`;

  return prompt;
}

/* ─── API Call ──────────────────────────────────────────── */

/**
 * 生成歌间串词
 * 使用非 streaming 的快速 LLM 调用
 */
export async function generateTransition(
  prevSong: SongInfo | null,
  nextSong: SongInfo,
  tasteProfile: MusicTasteProfile | null,
): Promise<string> {
  if (!DEEPSEEK_API_KEY) {
    // Fallback：简单模板串词
    return fallbackTransition(prevSong, nextSong);
  }

  const systemPrompt = buildTransitionPrompt(prevSong, nextSong, tasteProfile);

  try {
    const resp = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: '说串词' },
        ],
        max_tokens: 100,
        temperature: 0.9, // 稍高温度，让串词更有个性
        stream: false,
      }),
    });

    if (!resp.ok) {
      console.warn('[DJ Transition] API error:', resp.status);
      return fallbackTransition(prevSong, nextSong);
    }

    const data = await resp.json();
    const text = data.choices?.[0]?.message?.content?.trim() || '';

    if (text && text.length <= 80) {
      return text;
    }

    // 太长了就截断或用 fallback
    return text ? text.slice(0, 60) : fallbackTransition(prevSong, nextSong);
  } catch (err) {
    console.warn('[DJ Transition] Failed, using fallback:', err);
    return fallbackTransition(prevSong, nextSong);
  }
}

/* ─── Fallback ─────────────────────────────────────────── */

/** 当 LLM 不可用时的简单模板串词 */
function fallbackTransition(_prevSong: SongInfo | null, nextSong: SongInfo): string {
  const templates = [
    `来，${nextSong.artist}的《${nextSong.name}》接上`,
    `换个味儿，${nextSong.artist}来了`,
    `下一首，${nextSong.name}`,
    `接着来，${nextSong.artist}的${nextSong.name}`,
    `${nextSong.artist}接棒`,
  ];
  return templates[Math.floor(Math.random() * templates.length)];
}
