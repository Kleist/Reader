/**
 * Maps reader gestures to the feedback we store and learn from.
 *
 * The mapping is a product decision (see docs/ARCHITECTURE.md), kept in one
 * place so the UI and the server agree on what each gesture means.
 */
export const gestures = ["swipeLeft", "swipeRight", "scrolledToEnd"] as const;
export type Gesture = (typeof gestures)[number];

export type Feedback = {
  /** +1 = liked, -1 = disliked. Training label for the preference model. */
  label: 1 | -1;
  readLater: boolean;
  markRead: boolean;
};

const feedbackByGesture: Record<Gesture, Feedback> = {
  swipeRight: { label: 1, readLater: true, markRead: false },
  swipeLeft: { label: -1, readLater: false, markRead: true },
  scrolledToEnd: { label: 1, readLater: false, markRead: true },
};

export function feedbackFor(gesture: Gesture): Feedback {
  return feedbackByGesture[gesture];
}
