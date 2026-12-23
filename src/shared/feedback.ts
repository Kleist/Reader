/**
 * Maps reader gestures to the feedback we store and learn from.
 *
 * The mapping is a product decision (see docs/ARCHITECTURE.md), kept in one
 * place so the UI and the server agree on what each gesture means.
 */
export const gestures = ["swipeLeft", "swipeRight", "scrolledToEnd", "love"] as const;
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
  // A like the owner gives to the very best articles. Kept as its own gesture
  // so the log can tell it apart (and training can weigh it more later).
  love: { label: 1, readLater: false, markRead: true },
};

/**
 * What a gesture on a story's card means for the articles listed under the one shown.
 * They get the same label, but only the article shown is saved for later or loved:
 * the others tell the same story, so they would be repeats in those lists.
 */
export function gestureForRestOfStory(gesture: Gesture): Gesture {
  return feedbackByGesture[gesture].label === 1 ? "scrolledToEnd" : gesture;
}

export function feedbackFor(gesture: Gesture): Feedback {
  return feedbackByGesture[gesture];
}
