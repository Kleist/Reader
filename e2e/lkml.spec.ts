import {
  type ArticleCard,
  type FeedbackRequest,
  feedbackRequestSchema,
  type UndoRequest,
  undoRequestSchema,
} from "../src/shared/reader.ts";
import { expect, openFirstArticle, test } from "./support/signedIn.ts";

const standalonePatch: ArticleCard = {
  id: 101,
  title: "[PATCH 1/2] media: widget: Add stream support",
  sourceId: 1,
  sourceTitle: "linux-media",
  author: "Dev Example",
  url: "https://lore.kernel.org/linux-media/20261220-1-dev@example.org/",
  publishedAt: "2026-12-20T10:00:00Z",
  rating: null,
  score: null,
  contentHtml: `<pre>On Sun, 20 Dec 2026, Reviewer wrote:
&gt; Previous discussion line
&gt; Second quoted line

Add stream support to the widget driver.

Signed-off-by: Dev Example &lt;dev@example.org&gt;
---
 drivers/media/widget.c | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)

diff --git a/drivers/media/widget.c b/drivers/media/widget.c
--- a/drivers/media/widget.c
+++ b/drivers/media/widget.c
@@ -1,2 +1,2 @@
-static int old_mode = 0;
+static int new_mode = 1;
</pre>`,
};

const threadCard: ArticleCard = {
  id: 203,
  title: "[PATCH 2/2] media: widget: Wire IRQ handler",
  sourceId: 1,
  sourceTitle: "linux-media",
  author: "Dev Example",
  url: "https://lore.kernel.org/linux-media/20261220-2-dev@example.org/",
  publishedAt: "2026-12-20T12:30:00Z",
  rating: null,
  score: null,
  contentHtml: null,
  messages: [
    {
      id: 201,
      title: "[PATCH 2/2] media: widget: Wire IRQ handler",
      author: "Dev Example",
      url: "https://lore.kernel.org/linux-media/20261220-2-dev@example.org/",
      publishedAt: "2026-12-20T10:05:00Z",
      read: true,
      contentHtml: `<pre>Wire up the widget IRQ handler.

diff --git a/drivers/media/widget.c b/drivers/media/widget.c
--- a/drivers/media/widget.c
+++ b/drivers/media/widget.c
@@ -10,1 +10,2 @@
+return IRQ_HANDLED;
</pre>`,
    },
    {
      id: 202,
      title: "Re: [PATCH 2/2] media: widget: Wire IRQ handler",
      author: "Reviewer A",
      url: "https://lore.kernel.org/linux-media/20261220-2-rev@example.org/",
      publishedAt: "2026-12-20T12:00:00Z",
      read: false,
      contentHtml: `<pre>On Sun, 20 Dec 2026, Dev Example wrote:
&gt; Wire up the widget IRQ handler.

Looks good, one minor suggestion.
</pre>`,
    },
    {
      id: 203,
      title: "Re: [PATCH 2/2] media: widget: Wire IRQ handler",
      author: "Dev Example",
      url: "https://lore.kernel.org/linux-media/20261220-2-reply@example.org/",
      publishedAt: "2026-12-20T12:30:00Z",
      read: false,
      contentHtml: "<pre>Thanks, I will update this in v2.</pre>",
    },
  ],
};

test("highlights LKML patches and collapses quotes by default", async ({ page }) => {
  await page.route("**/api/queue", (route) =>
    route.fulfill({ json: { articles: [standalonePatch] } }),
  );
  await openFirstArticle(page);

  const patch = page.getByTestId("lkml-patch");
  await expect(patch).toBeVisible();
  await expect(patch).toContainText("@@ -1,2 +1,2 @@");
  await expect(patch).toContainText("-static int old_mode = 0;");
  await expect(patch).toContainText("+static int new_mode = 1;");
  await expect(patch.locator(".text-purple-300", { hasText: "static" }).first()).toBeVisible();

  const quote = page.getByTestId("lkml-quote");
  await expect(quote).toBeVisible();
  await expect(quote).not.toHaveAttribute("open", "");
  await expect(quote.getByText("Previous discussion line")).toBeHidden();

  // Space on a focused <summary> must toggle <details> natively without scrolling or rating.
  const summary = quote.locator("summary");
  await summary.focus();
  await page.keyboard.press(" ");
  await expect(quote).toHaveAttribute("open", "");
  await expect(quote.getByText("Previous discussion line")).toBeVisible();
  await page.keyboard.press(" ");
  await expect(quote).not.toHaveAttribute("open", "");
});

test("collapses previously read patch in thread card and only rates all unread replies", async ({
  page,
}) => {
  const feedback: FeedbackRequest[] = [];
  const undone: UndoRequest[] = [];

  await page.route("**/api/queue", (route) => route.fulfill({ json: { articles: [threadCard] } }));
  await page.route("**/api/feedback", async (route) => {
    feedback.push(feedbackRequestSchema.parse(route.request().postDataJSON()));
    await route.fulfill({ status: 204 });
  });
  await page.route("**/api/feedback/undo", async (route) => {
    undone.push(undoRequestSchema.parse(route.request().postDataJSON()));
    await route.fulfill({ status: 204 });
  });

  await openFirstArticle(page);

  const readMsg = page.getByTestId("thread-message-read");
  await expect(readMsg).toBeVisible();
  await expect(readMsg).not.toHaveAttribute("open", "");
  await expect(readMsg).toContainText("Read");

  // Expanding the previously read message with Space reveals its syntax-highlighted patch.
  await readMsg.locator("summary").focus();
  await page.keyboard.press(" ");
  await expect(readMsg).toHaveAttribute("open", "");
  await expect(readMsg.getByTestId("lkml-patch")).toContainText("IRQ_HANDLED");

  const unreadMsgs = page.getByTestId("thread-message-unread");
  await expect(unreadMsgs).toHaveCount(2);
  await expect(unreadMsgs.nth(0)).toContainText("Looks good, one minor suggestion.");
  await expect(unreadMsgs.nth(0).getByTestId("lkml-quote")).not.toHaveAttribute("open", "");
  await expect(unreadMsgs.nth(1)).toContainText("Thanks, I will update this in v2.");

  await page.getByRole("button", { name: "Like", exact: true }).click();
  await expect(page.getByText("All caught up")).toBeVisible();
  await expect
    .poll(() => feedback)
    .toEqual([
      { articleId: 202, gesture: "swipeRight" },
      { articleId: 203, gesture: "swipeRight" },
    ]);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: threadCard.title })).toBeVisible();
  await expect.poll(() => undone).toEqual([{ articleId: 202 }, { articleId: 203 }]);
});

test("names each patch on a series card", async ({ page }) => {
  const mail = (id: number, title: string, read = false) => ({
    id,
    title,
    author: "Dev Example",
    url: null,
    publishedAt: "2026-12-20T10:00:00Z",
    contentHtml: `<pre>Mail ${id}</pre>`,
    read,
  });
  const series: ArticleCard = {
    ...threadCard,
    title: "[PATCH 0/2] media: widget: Add streams",
    messages: [
      mail(301, "[PATCH 0/2] media: widget: Add streams"),
      mail(302, "[PATCH 1/2] media: widget: Prepare", true),
      mail(303, "[PATCH 2/2] media: widget: Add stream support"),
      mail(304, "Re: [PATCH 2/2] media: widget: Add stream support"),
    ],
  };
  await page.route("**/api/queue", (route) => route.fulfill({ json: { articles: [series] } }));
  await openFirstArticle(page);

  const unread = page.getByTestId("thread-message-unread");
  // The cover letter's subject is the card's heading already.
  await expect(unread.nth(0).getByRole("heading")).toHaveCount(0);
  await expect(unread.nth(1).getByRole("heading")).toHaveText(
    "[PATCH 2/2] media: widget: Add stream support",
  );
  await expect(unread.nth(2).getByRole("heading")).toHaveText(
    "Re: [PATCH 2/2] media: widget: Add stream support",
  );
  await expect(page.getByTestId("thread-message-read")).toContainText(
    "[PATCH 1/2] media: widget: Prepare",
  );
});
