import {
  db,
  collection,
  getDocs,
  doc,
  query,
  orderBy,
  writeBatch
} from '../firebase';

/**
 * Estimates UTF-8 byte size of a plain JSON-serializable payload.
 */
export function estimateJsonUtf8Bytes(value) {
  const json = JSON.stringify(value);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length;
  }
  return json.length * 3;
}

/**
 * Loads chapters for a book: uses inline `book.chapters` when present,
 * or falls back to `books/{book.id}/chapters` subcollection for large (>1MB) books.
 */
export async function fetchBookChapters(book) {
  if (!book) return [];
  if (Array.isArray(book.chapters) && book.chapters.length > 0) {
    return book.chapters;
  }
  if (!book.id) return [];

  const chaptersCol = collection(db, 'books', book.id, 'chapters');
  const snap = await getDocs(query(chaptersCol, orderBy('order', 'asc')));
  return snap.docs.map(d => {
    const data = d.data();
    return {
      id: d.id,
      order: data.order,
      ...(data.pageNum ? { pageNum: data.pageNum } : {}),
      title: data.title || d.id,
      content: Array.isArray(data.content) ? data.content : [String(data.content || '')]
    };
  });
}

/**
 * Syncs chapters into `books/{bookId}/chapters` subcollection in fast Firestore batches,
 * deleting any stale chapter documents no longer present.
 */
export async function syncBookChaptersSubcollection(bookId, sanitizedChapters = []) {
  if (!bookId) return;
  const chaptersColRef = collection(db, 'books', bookId, 'chapters');
  const keepIds = new Set(sanitizedChapters.map((ch, i) => ch.id || `chapter_${i + 1}`));
  const existingSnap = await getDocs(chaptersColRef);

  const ops = [];
  for (const existingDoc of existingSnap.docs) {
    if (!keepIds.has(existingDoc.id)) {
      ops.push({ type: 'delete', ref: existingDoc.ref });
    }
  }
  for (let i = 0; i < sanitizedChapters.length; i++) {
    const ch = sanitizedChapters[i];
    const chId = ch.id || `chapter_${i + 1}`;
    ops.push({
      type: 'set',
      ref: doc(chaptersColRef, chId),
      data: {
        order: i + 1,
        ...(ch.pageNum ? { pageNum: ch.pageNum } : {}),
        title: ch.title,
        content: ch.content
      }
    });
  }

  // Commit in chunks of 400 (Firestore batch limit is 500)
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + 400);
    for (const op of slice) {
      if (op.type === 'delete') {
        batch.delete(op.ref);
      } else {
        batch.set(op.ref, op.data);
      }
    }
    await batch.commit();
  }
}
