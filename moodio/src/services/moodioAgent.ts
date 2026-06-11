export type MoodioAgentEventType = 'alarm_fired' | 'alarm_updated' | 'wake_word';

export interface MoodioAgentEvent<TPayload = Record<string, unknown>> {
  id: number;
  type: MoodioAgentEventType;
  payload: TPayload;
  createdAt: string;
}

export interface AlarmFiredPayload {
  alarmId: string;
  routine: string;
  source: string;
  time: string;
}

export interface WakeWordPayload {
  transcript: string;
  source: string;
  time: string;
}

export interface MoodioAlarm {
  id: string;
  enabled: boolean;
  time: string;
  routine: string;
  days: number[];
  lastFiredDate?: string;
}

export interface MoodioAlarmsResponse {
  alarms: MoodioAlarm[];
  now?: {
    iso: string;
    localTime: string;
    weekday: number;
  };
}

export interface AlarmUpdatedPayload {
  alarm: MoodioAlarm;
  alarms: MoodioAlarm[];
  source: string;
  time: string;
}

export interface AgentSubscription {
  close: () => void;
}

const AGENT_EVENTS_URL = import.meta.env.VITE_MOODIO_AGENT_EVENTS_URL || '';
const AGENT_BASE_URL = import.meta.env.VITE_MOODIO_AGENT_BASE_URL || AGENT_EVENTS_URL.replace(/\/events$/, '');

function assertAgentConfigured(): string {
  if (!AGENT_BASE_URL) {
    throw new Error('Moodio Agent is not configured');
  }
  return AGENT_BASE_URL;
}

export async function getMoodioAlarms(): Promise<MoodioAlarmsResponse> {
  const response = await fetch(`${assertAgentConfigured()}/alarms`);
  if (!response.ok) {
    throw new Error(`Agent alarms failed with ${response.status}`);
  }
  return response.json() as Promise<MoodioAlarmsResponse>;
}

export async function setMoodioAlarmEnabled(alarmId: string, enabled: boolean): Promise<MoodioAlarmsResponse> {
  const response = await fetch(`${assertAgentConfigured()}/alarms/${encodeURIComponent(alarmId)}/${enabled ? 'enable' : 'disable'}`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`Agent alarm toggle failed with ${response.status}`);
  }
  return response.json() as Promise<MoodioAlarmsResponse>;
}

export async function saveMoodioAlarm(alarm: MoodioAlarm): Promise<MoodioAlarmsResponse> {
  const response = await fetch(`${assertAgentConfigured()}/alarms`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(alarm),
  });
  if (!response.ok) {
    throw new Error(`Agent alarm save failed with ${response.status}`);
  }
  return response.json() as Promise<MoodioAlarmsResponse>;
}

export async function fireMoodioAlarm(alarmId: string): Promise<{ ok: boolean; alarm: MoodioAlarm; event: MoodioAgentEvent<AlarmFiredPayload> }> {
  const response = await fetch(`${assertAgentConfigured()}/alarms/${encodeURIComponent(alarmId)}/fire`, {
    method: 'POST',
  });
  if (!response.ok) {
    throw new Error(`Agent alarm fire failed with ${response.status}`);
  }
  return response.json() as Promise<{ ok: boolean; alarm: MoodioAlarm; event: MoodioAgentEvent<AlarmFiredPayload> }>;
}

export function subscribeToMoodioAgent(
  onEvent: (event: MoodioAgentEvent) => void,
  onStatusChange?: (connected: boolean) => void,
): AgentSubscription {
  if (!AGENT_EVENTS_URL) {
    onStatusChange?.(false);
    return {
      close() {
        onStatusChange?.(false);
      },
    };
  }

  const source = new EventSource(AGENT_EVENTS_URL);

  source.onopen = () => {
    onStatusChange?.(true);
  };

  source.onerror = () => {
    onStatusChange?.(false);
  };

  source.addEventListener('alarm_fired', (event) => {
    onEvent(parseAgentEvent(event));
  });

  source.addEventListener('alarm_updated', (event) => {
    onEvent(parseAgentEvent(event));
  });

  source.addEventListener('wake_word', (event) => {
    onEvent(parseAgentEvent(event));
  });

  return {
    close() {
      source.close();
      onStatusChange?.(false);
    },
  };
}

function parseAgentEvent(event: MessageEvent<string>): MoodioAgentEvent {
  try {
    return JSON.parse(event.data) as MoodioAgentEvent;
  } catch {
    return {
      id: Number(event.lastEventId) || Date.now(),
      type: event.type as MoodioAgentEventType,
      payload: {},
      createdAt: new Date().toISOString(),
    };
  }
}
