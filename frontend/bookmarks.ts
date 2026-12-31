import { request } from "./transport";

// One call for every "북마크 저장" entry (post, file browser, wiki). Returns the
// sentence to show in a toast.
export async function saveBookmark(
  type: "post" | "file" | "wiki",
  id: string,
): Promise<string> {
  try {
    await request("bookmarks", "POST", { target_type: type, target_id: id });
    window.dispatchEvent(new Event("lm-memos"));
    return "북마크에 저장했습니다.";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
