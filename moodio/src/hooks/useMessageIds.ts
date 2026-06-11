import { useRef } from 'react';

export function useMessageIds(initialIds: number[]): () => number {
  const nextMessageIdRef = useRef(Math.max(...initialIds) + 1);

  return function nextMessageId(): number {
    const id = nextMessageIdRef.current;
    nextMessageIdRef.current += 1;
    return id;
  };
}
