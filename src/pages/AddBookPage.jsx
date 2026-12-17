import React, { useState, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  BookOpen, Upload, FileText, ArrowLeft, Loader2, Image as ImageIcon,
  Sparkles, Code, Plus, Trash2, CheckCircle2, Gamepad2,
  AlertTriangle, Copy, Download, RefreshCw, Wrench, Check, Languages
} from 'lucide-react';
import {
  storage, ref, uploadBytes, getDownloadURL,
  db, addDoc, updateDoc, doc, collection, serverTimestamp
} from '../firebase';
import { extractDocumentToBookJson, normalizeChaptersArray } from '../utils/docExtractor';
import { detectBookLanguage, detectTextEncoding } from '../utils/tamilEncoding';
import { estimateJsonUtf8Bytes, fetchBookChapters, syncBookChaptersSubcollection } from '../utils/chapterStorage';
import { generateAutoQuiz, generateAutoWords } from '../utils/gameGenerator';

export default function AddBookPage({ categories = [], authors = [], editingBook, onSaveComplete }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const jsonFileInputRef = useRef(null);
  const [bookForm, setBookForm] = useState({
    title: editingBook?.title || '',
    author: editingBook?.author || (authors[0]?.name || 'Morgan Housel'),
    category: editingBook?.category || (categories[0]?.name || 'Self Help'),
    price: editingBook?.price || '20',
    description: editingBook?.description || '',
    status: editingBook?.status || 'Active',
    language: editingBook?.language || 'auto',
    cover: editingBook?.cover || '',
    pdfUrl: editingBook?.pdfUrl || ''
  });

  const [coverFile, setCoverFile] = useState(null);
  const [pdfFile, setPdfFile] = useState(null);
  const [uploadedDoc, setUploadedDoc] = useState(null); // { buffer, name } for re-extraction
  const [docEncoding, setDocEncoding] = useState('auto'); // 'auto' | 'unicode' | 'bamini' | 'tscii' | 'tab'
  const [extractionMeta, setExtractionMeta] = useState(null);
  const [extractError, setExtractError] = useState('');
  const [loading, setLoading] = useState(false);

  // JSON preview / editor state
  const [copiedJson, setCopiedJson] = useState(false);
  const [jsonEditMode, setJsonEditMode] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState('');

  // Chapter & Text JSON state for dynamic mobile reading
  const [chapters, setChapters] = useState(() => {
    if (editingBook?.chapters && editingBook.chapters.length > 0) {
      return editingBook.chapters;
    }
    return [
      { id: 'chapter_1', title: 'Chapter 1: Introduction', content: ['Welcome to the book! Upload a PDF file or edit these paragraphs directly to generate dynamic mobile text.'] }
    ];
  });
  const [extractingPdf, setExtractingPdf] = useState(false);
  const [activeTab, setActiveTab] = useState(() => {
    const initialTab = searchParams.get('tab');
    return ['details', 'chapters', 'games', 'json'].includes(initialTab) ? initialTab : 'details';
  }); // 'details' | 'chapters' | 'games' | 'json'

  // Interactive Games state for this book
  const [bookQuizzes, setBookQuizzes] = useState(editingBook?.quizzes || [
    {
      id: 'q_1',
      question: "Who wrote 'Harry Potter'?",
      options: ["J.R.R. Tolkien", "J.K. Rowling", "George R.R. Martin", "Stephen King"],
      correctAnswer: "J.K. Rowling"
    }
  ]);
  const [bookWords, setBookWords] = useState(editingBook?.words || [
    {
      id: 'w_1',
      word: "THEME",
      clue: "The main idea or underlying meaning in a story",
      points: 200
    }
  ]);

  // Sync state if editingBook changes (including loading subcollection chapters for >1MB books)
  React.useEffect(() => {
    let cancelled = false;
    if (editingBook) {
      setBookForm(prev => ({
        ...prev,
        language: editingBook.language || 'auto'
      }));
      if (editingBook.chapters && editingBook.chapters.length > 0) {
        setChapters(editingBook.chapters);
      } else if (editingBook.id && (editingBook.chaptersStoredInSubcollection || editingBook.totalChapters > 0)) {
        fetchBookChapters(editingBook)
          .then(loaded => {
            if (!cancelled && loaded.length > 0) setChapters(loaded);
          })
          .catch(err => console.warn('Could not load chapters subcollection:', err));
      }
    }
    if (editingBook?.quizzes && editingBook.quizzes.length > 0) {
      setBookQuizzes(editingBook.quizzes);
    }
    if (editingBook?.words && editingBook.words.length > 0) {
      setBookWords(editingBook.words);
    }
    return () => {
      cancelled = true;
    };
  }, [editingBook]);

  const runExtraction = async (arrayBuffer, fileName, encodingOverride = docEncoding) => {
    setExtractingPdf(true);
    setExtractError('');
    try {
      const result = await extractDocumentToBookJson(arrayBuffer, fileName, {
        encoding: encodingOverride
      });

      const extractedChapters = result.chapters || [];
      if (extractedChapters.length > 0) {
        setChapters(extractedChapters);
      }
      setExtractionMeta(result.metadata || null);

      if (result.metadata?.language?.code || result.importedTitle || result.importedAuthor) {
        setBookForm(prev => ({
          ...prev,
          title: prev.title || result.importedTitle || prev.title,
          author: result.importedAuthor || prev.author,
          category: result.importedCategory || prev.category,
          price: result.importedPrice || prev.price,
          cover: prev.cover || result.importedCover || prev.cover,
          pdfUrl: prev.pdfUrl || result.importedPdfUrl || prev.pdfUrl,
          description: prev.description || result.importedDescription || prev.description,
          language: result.importedLanguage || result.metadata?.language?.code || prev.language
        }));
      }

      if (result.importedQuizzes && result.importedQuizzes.length > 0) {
        setBookQuizzes(result.importedQuizzes);
      }
      if (result.importedWords && result.importedWords.length > 0) {
        setBookWords(result.importedWords);
      }

      // Generate contextual book quiz & word games from extracted chapters if JSON didn't provide them
      const fullText = extractedChapters
        .map(ch => (Array.isArray(ch.content) ? ch.content.join(' ') : String(ch.content || '')))
        .join(' ');
      const baseTitle = bookForm.title || result.importedTitle || fileName.replace(/\.[^.]+$/, '');
      if (!result.importedQuizzes || result.importedQuizzes.length === 0) {
        const autoQ = generateAutoQuiz([], baseTitle, bookForm.author || result.importedAuthor || '', 4, fullText);
        if (autoQ.length > 0) setBookQuizzes(autoQ);
      }
      if (!result.importedWords || result.importedWords.length === 0) {
        const autoW = generateAutoWords([], fullText, 4);
        if (autoW.length > 0) setBookWords(autoW);
      }
    } catch (err) {
      console.warn('Document extraction error:', err);
      setExtractError(err?.message || 'Failed to extract document text.');
    } finally {
      setExtractingPdf(false);
    }
  };

  // Handles any Document upload (.pdf, .epub, .docx, .html, .rtf, .txt, .md, .json)
  const processUploadedFile = async (file, inputEl = null) => {
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      alert('⚠️ File size exceeds 50MB limit.');
      if (inputEl) inputEl.value = '';
      setPdfFile(null);
      setUploadedDoc(null);
      return;
    }

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    setPdfFile(isPdf ? file : null);

    try {
      const arrayBuffer = await file.arrayBuffer();
      setUploadedDoc({ buffer: arrayBuffer, name: file.name, size: file.size });
      await runExtraction(arrayBuffer, file.name, docEncoding);
    } catch (err) {
      setExtractError(err?.message || 'Unable to read uploaded file.');
    }
  };

  const handleDocumentChange = async (e) => {
    const file = e.target.files?.[0];
    await processUploadedFile(file, e.target);
  };

  const handleRepairExistingChapters = (encodingOverride = docEncoding) => {
    const repaired = normalizeChaptersArray(chapters, encodingOverride);
    setChapters(repaired);
    const fullText = repaired.map(ch => `${ch.title} ${(ch.content || []).join(' ')}`).join(' ');
    const lang = detectBookLanguage(fullText);
    setBookForm(prev => ({ ...prev, language: lang.code }));
    setExtractionMeta(prev => ({
      ...(prev || {}),
      language: lang,
      encoding: encodingOverride === 'auto' ? 'unicode' : encodingOverride,
      totalPages: repaired.length,
      textPages: repaired.length,
      emptyPages: 0,
      totalParagraphs: repaired.reduce((sum, ch) => sum + (ch.content?.length || 0), 0),
      totalWords: fullText.trim() ? fullText.trim().split(/\s+/).length : 0,
      jsonBytes: new TextEncoder().encode(JSON.stringify(repaired)).length,
      warnings: []
    }));
  };

  const handleSaveBook = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      let coverUrl = bookForm.cover || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=200';
      let pdfUrl = bookForm.pdfUrl || '';

      if (coverFile) {
        try {
          console.log('Uploading cover to Firebase Storage...');
          const storageRef = ref(storage, `covers/${Date.now()}_${coverFile.name}`);
          const snapshot = await uploadBytes(storageRef, coverFile);
          coverUrl = await getDownloadURL(snapshot.ref);
        } catch (err) {
          console.warn('Firebase Storage Cover upload fallback:', err);
          coverUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.readAsDataURL(coverFile);
          });
        }
      }

      if (pdfFile) {
        try {
          console.log('Uploading PDF to Firebase Storage...');
          const pdfStorageRef = ref(storage, `books_pdf/${Date.now()}_${pdfFile.name}`);
          const snapshot = await uploadBytes(pdfStorageRef, pdfFile);
          pdfUrl = await getDownloadURL(snapshot.ref);
        } catch (err) {
          console.warn('Firebase Storage PDF upload error:', err);
          if (pdfFile.size <= 750000) {
            pdfUrl = await new Promise((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result);
              reader.readAsDataURL(pdfFile);
            });
          } else {
            alert(
              '⚠️ Firebase Storage Permission Error (403 Forbidden):\n\n' +
              'Your PDF file is larger than 1MB, so it must be stored in Firebase Storage.\n' +
              'Please open your Firebase Console -> Storage -> Rules tab and set:\n\n' +
              'allow read, write: if true;\n\n' +
              'Then retry saving.'
            );
            setLoading(false);
            return;
          }
        }
      }

      // Check for duplicate words inside bookWords
      const wordNames = bookWords.map(w => {
        const raw = (w.word || '').replace(/\s+/g, '').trim().normalize('NFC');
        return /^[A-Za-z]+$/.test(raw) ? raw.toUpperCase() : raw;
      }).filter(Boolean);
      const duplicateWord = wordNames.find((item, index) => wordNames.indexOf(item) !== index);
      if (duplicateWord) {
        alert(`⚠️ Duplicate Word in Game List!\nThe target word "${duplicateWord}" is listed more than once. Each target word must be unique.`);
        setLoading(false);
        return;
      }

      // Check for duplicate questions inside bookQuizzes
      const questionsList = bookQuizzes.map(q => (q.question || '').toLowerCase().trim()).filter(Boolean);
      const duplicateQuestion = questionsList.find((item, index) => questionsList.indexOf(item) !== index);
      if (duplicateQuestion) {
        alert(`⚠️ Duplicate Quiz Question!\nA question appears more than once in your Book Quiz list. Please make sure every question is unique.`);
        setLoading(false);
        return;
      }

      // Format & normalize clean UTF-8 chapters JSON (NFC normalized, auto-converts legacy Tamil if present)
      const sanitizedChapters = normalizeChaptersArray(chapters, docEncoding);
      const fullBookText = sanitizedChapters.map(ch => `${ch.title} ${ch.content.join(' ')}`).join(' ');
      const detectedLang = detectBookLanguage(fullBookText);
      const finalLanguage = bookForm.language && bookForm.language !== 'auto' ? bookForm.language : detectedLang.code;

      const bookData = {
        title: bookForm.title.normalize('NFC'),
        author: bookForm.author.normalize('NFC'),
        category: bookForm.category,
        language: finalLanguage,
        price: Number(bookForm.price),
        description: (bookForm.description || '').normalize('NFC'),
        status: bookForm.status || 'Active',
        cover: coverUrl,
        pdfUrl: pdfUrl,
        chapters: sanitizedChapters, // Clean JSON Chapter Array stored in book doc when under Firestore 1MB limit
        totalChapters: sanitizedChapters.length,
        chaptersStoredInSubcollection: false,
        quizzes: bookQuizzes, // Book Quiz Questions
        words: bookWords, // Word Scramble Puzzles
        hasTextJson: sanitizedChapters.length > 0,
        updatedAt: serverTimestamp()
      };

      // Firestore enforces a strict 1,048,576-byte limit per document (including internal field/protobuf overhead).
      // Large Tamil Unicode books (> ~880 KB JSON) must store chapters in the `books/{id}/chapters` subcollection.
      const estimatedBytes = estimateJsonUtf8Bytes(bookData);
      const mustOffloadChapters = estimatedBytes > 880000;

      if (mustOffloadChapters) {
        bookData.chapters = [];
        bookData.chaptersStoredInSubcollection = true;

        // Also try uploading full JSON to Firebase Storage as a fast single-fetch bundle if Storage rules permit
        try {
          const jsonBlob = new Blob([JSON.stringify(sanitizedChapters)], { type: 'application/json;charset=utf-8' });
          const jsonRef = ref(storage, `books_json/${editingBook?.id || Date.now()}_chapters.json`);
          const jsonSnap = await uploadBytes(jsonRef, jsonBlob);
          bookData.chaptersJsonUrl = await getDownloadURL(jsonSnap.ref);
        } catch (storageJsonErr) {
          console.warn('Optional Storage JSON upload skipped:', storageJsonErr);
        }

        const remainingBytes = estimateJsonUtf8Bytes(bookData);
        if (remainingBytes > 900000) {
          alert(
            `⚠️ Book metadata still exceeds Firestore's 1MB document limit (${Math.round(remainingBytes / 1024)} KB) even after moving chapters to subcollection.\n` +
            `This usually means a large Cover Image or PDF was embedded as inline base64 data. Please use a Firebase Storage URL instead.`
          );
          setLoading(false);
          return;
        }
      }

      let targetBookId = editingBook?.id;

      if (targetBookId) {
        await updateDoc(doc(db, 'books', targetBookId), bookData);
      } else {
        bookData.createdAt = serverTimestamp();
        bookData.downloads = 0;
        bookData.reads = 0;
        const newDocRef = await addDoc(collection(db, 'books'), bookData);
        targetBookId = newDocRef.id;
      }

      // Sync chapters subcollection in fast Firestore writeBatch chunks (required for >1MB books, streaming for all books)
      if (targetBookId && sanitizedChapters.length > 0) {
        try {
          await syncBookChaptersSubcollection(targetBookId, sanitizedChapters);
        } catch (subColErr) {
          if (mustOffloadChapters) {
            throw new Error('Saved book metadata, but failed to write chapters subcollection: ' + subColErr.message);
          }
          console.warn('Could not update chapters subcollection:', subColErr);
        }
      }

      if (onSaveComplete) onSaveComplete();
      navigate('/books');
    } catch (error) {
      alert('Error saving book: ' + error.message);
    } finally {
      setLoading(false);
    }
  };

  // Chapter manipulation helpers
  const handleAddChapter = () => {
    const newId = `chapter_${chapters.length + 1}`;
    setChapters([...chapters, { id: newId, title: `Chapter ${chapters.length + 1}`, content: ['Write paragraph here...'] }]);
  };

  const handleUpdateChapterTitle = (index, newTitle) => {
    const updated = [...chapters];
    updated[index].title = newTitle;
    setChapters(updated);
  };

  const handleUpdateChapterContent = (index, textStr) => {
    const updated = [...chapters];
    updated[index].content = textStr.split('\n\n').filter(Boolean);
    setChapters(updated);
  };

  const handleDeleteChapter = (index) => {
    if (chapters.length <= 1) {
      alert('A book must contain at least 1 chapter.');
      return;
    }
    setChapters(chapters.filter((_, i) => i !== index));
  };

  return (
    <div style={{ maxWidth: '920px', margin: '0 auto' }}>
      {/* Page Navigation Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem' }}>
        <button className="btn btn-outline" onClick={() => navigate('/books')} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
          <ArrowLeft size={16} /> Back to Books
        </button>
        <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Upload PDF & generate Text/JSON for mobile reader</span>
      </div>

      <div className="card" style={{ padding: '2rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem', paddingBottom: '1rem', borderBottom: '1px solid var(--border-color)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
            <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'var(--primary-light)', color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <BookOpen size={24} />
            </div>
            <div>
              <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-dark)' }}>
                {editingBook ? 'Edit Book Details' : 'Add New Book'}
              </h2>
              <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>PDF Upload + Auto Text/JSON Extraction for Native Reader</p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div style={{ display: 'flex', background: '#f1f5f9', padding: '0.25rem', borderRadius: '8px', gap: '0.25rem' }}>
            <button
              type="button"
              onClick={() => setActiveTab('details')}
              style={{
                border: 'none',
                padding: '0.45rem 0.9rem',
                borderRadius: '6px',
                fontSize: '0.825rem',
                fontWeight: 700,
                cursor: 'pointer',
                background: activeTab === 'details' ? '#fff' : 'transparent',
                color: activeTab === 'details' ? 'var(--primary)' : 'var(--text-muted)',
                boxShadow: activeTab === 'details' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none'
              }}
            >
              Book Details & PDF
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('chapters')}
              style={{
                border: 'none',
                padding: '0.45rem 0.9rem',
                borderRadius: '6px',
                fontSize: '0.825rem',
                fontWeight: 700,
                cursor: 'pointer',
                background: activeTab === 'chapters' ? '#fff' : 'transparent',
                color: activeTab === 'chapters' ? 'var(--primary)' : 'var(--text-muted)',
                boxShadow: activeTab === 'chapters' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem'
              }}
            >
              <Sparkles size={14} color="#8b5cf6" /> Chapters ({chapters.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('games')}
              style={{
                border: 'none',
                padding: '0.45rem 0.9rem',
                borderRadius: '6px',
                fontSize: '0.825rem',
                fontWeight: 700,
                cursor: 'pointer',
                background: activeTab === 'games' ? '#fff' : 'transparent',
                color: activeTab === 'games' ? 'var(--primary)' : 'var(--text-muted)',
                boxShadow: activeTab === 'games' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem'
              }}
            >
              <Gamepad2 size={14} color="#f59e0b" /> Games ({bookQuizzes.length + bookWords.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('json')}
              style={{
                border: 'none',
                padding: '0.45rem 0.9rem',
                borderRadius: '6px',
                fontSize: '0.825rem',
                fontWeight: 700,
                cursor: 'pointer',
                background: activeTab === 'json' ? '#fff' : 'transparent',
                color: activeTab === 'json' ? 'var(--primary)' : 'var(--text-muted)',
                boxShadow: activeTab === 'json' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem'
              }}
            >
              <Code size={14} /> Mobile JSON
            </button>
          </div>
        </div>

        {(() => {
          const sampleText = chapters
            .slice(0, 10)
            .map(ch => `${ch?.title || ''} ${(Array.isArray(ch?.content) ? ch.content.join(' ') : String(ch?.content || ''))}`)
            .join('\n');
          const legacyDetected = detectTextEncoding(sampleText);
          if (legacyDetected === 'unicode') return null;
          return (
            <div style={{ marginBottom: '1.25rem', padding: '0.85rem 1rem', borderRadius: '10px', background: '#eff6ff', border: '1px solid #bfdbfe', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: '#1e40af', fontSize: '0.84rem', fontWeight: 600 }}>
                <AlertTriangle size={18} color="#2563eb" style={{ flexShrink: 0 }} />
                <span>
                  Legacy Tamil font text detected (<b>{legacyDetected.toUpperCase()}</b>) in {chapters.length} section(s). No PDF re-upload needed — convert to clean Tamil Unicode right here!
                </span>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleRepairExistingChapters(legacyDetected)}
                style={{ fontSize: '0.8rem', padding: '0.45rem 0.9rem', whiteSpace: 'nowrap' }}
              >
                <Wrench size={14} /> Convert All to Tamil Unicode
              </button>
            </div>
          );
        })()}

        <form onSubmit={handleSaveBook}>
          <input
            ref={jsonFileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleDocumentChange}
            style={{ display: 'none' }}
          />
          {activeTab === 'details' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.25rem' }}>
                <div className="form-group">
                  <label className="form-label">Book Title *</label>
                  <input className="form-control" placeholder="Enter book title" value={bookForm.title} onChange={e => setBookForm({ ...bookForm, title: e.target.value })} required />
                </div>

                <div className="form-group">
                  <label className="form-label">Author Name *</label>
                  <select
                    className="form-control"
                    value={bookForm.author}
                    onChange={e => setBookForm({ ...bookForm, author: e.target.value })}
                    required
                  >
                    {bookForm.author && !(authors.length > 0 ? authors.some(a => a.name === bookForm.author) : ['Morgan Housel', 'James Clear', 'Robert Kiyosaki'].includes(bookForm.author)) && (
                      <option value={bookForm.author}>{bookForm.author}</option>
                    )}
                    {authors.length > 0 ? (
                      authors.map(a => <option key={a.id} value={a.name}>{a.name}</option>)
                    ) : (
                      <>
                        <option value="Morgan Housel">Morgan Housel</option>
                        <option value="James Clear">James Clear</option>
                        <option value="Robert Kiyosaki">Robert Kiyosaki</option>
                      </>
                    )}
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '1.15rem' }}>
                <div className="form-group">
                  <label className="form-label">Category *</label>
                  <select className="form-control" value={bookForm.category} onChange={e => setBookForm({ ...bookForm, category: e.target.value })}>
                    {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    <option>Self Help</option>
                    <option>Productivity</option>
                    <option>Fiction</option>
                    <option>Wellness</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Book Language</label>
                  <select className="form-control" value={bookForm.language} onChange={e => setBookForm({ ...bookForm, language: e.target.value })}>
                    <option value="auto">Auto Detect (Tamil / English / Any)</option>
                    <option value="ta">Tamil (தமிழ்)</option>
                    <option value="en">English</option>
                    <option value="ta-en">Tamil + English (Bilingual)</option>
                    <option value="multilingual">Other Unicode Language</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Price (₹) *</label>
                  <input className="form-control" type="number" placeholder="20" value={bookForm.price} onChange={e => setBookForm({ ...bookForm, price: e.target.value })} required />
                </div>

                <div className="form-group">
                  <label className="form-label">Status</label>
                  <select className="form-control" value={bookForm.status} onChange={e => setBookForm({ ...bookForm, status: e.target.value })}>
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              {/* File Upload & Direct URL Sections */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.25rem', margin: '1rem 0' }}>
                {/* Cover Upload & URL Card */}
                <div style={{ border: '2px dashed var(--border-color)', padding: '1.25rem', borderRadius: '10px', background: '#fafafa' }}>
                  <div style={{ textAlign: 'center', marginBottom: '0.75rem' }}>
                    <ImageIcon size={32} color="var(--primary)" style={{ marginBottom: '0.25rem' }} />
                    <div style={{ fontSize: '0.85rem', fontWeight: 700 }}>Book Cover Image</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>JPG, PNG (Max 50MB) or Image URL</div>
                  </div>
                  
                  <div className="form-group" style={{ marginBottom: '0.75rem' }}>
                    <label className="form-label" style={{ fontSize: '0.75rem' }}>Upload Image File</label>
                    <input 
                      type="file" 
                      accept="image/*" 
                      onChange={e => {
                        const file = e.target.files[0];
                        if (file && file.size > 50 * 1024 * 1024) {
                          alert('⚠️ File size exceeds 50MB limit.');
                          e.target.value = '';
                          setCoverFile(null);
                          return;
                        }
                        setCoverFile(file);
                      }} 
                      className="form-control" 
                      style={{ fontSize: '0.8rem' }} 
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.75rem' }}>Or Cover Storage/Image URL</label>
                    <input 
                      type="url" 
                      className="form-control" 
                      placeholder="https://firebasestorage.googleapis.com/..." 
                      value={bookForm.cover} 
                      onChange={e => setBookForm({ ...bookForm, cover: e.target.value })} 
                      style={{ fontSize: '0.8rem' }} 
                    />
                  </div>
                </div>

                {/* Document / EPUB / PDF Upload & URL Card (no accept filter so macOS never greys out .epub/.docx/.rtf/.json) */}
                <div
                  onDragOver={e => e.preventDefault()}
                  onDrop={e => {
                    e.preventDefault();
                    const dropped = e.dataTransfer.files?.[0];
                    if (dropped) processUploadedFile(dropped);
                  }}
                  style={{ border: '2px dashed #ff9466', padding: '1.25rem', borderRadius: '10px', background: '#fff7ed' }}
                >
                  <div style={{ textAlign: 'center', marginBottom: '0.75rem' }}>
                    <FileText size={32} color="#ea580c" style={{ marginBottom: '0.25rem' }} />
                    <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#ea580c' }}>All Book Documents (.epub, .pdf, .docx, .html, .rtf, .txt, .json)</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Click or drag &amp; drop any Tamil / English book file (EPUB recommended for mobile)</div>
                  </div>

                  <div className="form-group" style={{ marginBottom: '0.65rem' }}>
                    <label className="form-label" style={{ fontSize: '0.75rem', color: '#ea580c' }}>Upload Any Book File (Max 50MB)</label>
                    <input
                      type="file"
                      onChange={handleDocumentChange}
                      className="form-control"
                      style={{ fontSize: '0.8rem', background: '#fff' }}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: '0.65rem' }}>
                    <label className="form-label" style={{ fontSize: '0.75rem', color: '#ea580c', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <Languages size={13} /> Document Encoding / Tamil Font Mode
                    </label>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <select
                        className="form-control"
                        value={docEncoding}
                        onChange={e => {
                          const nextEnc = e.target.value;
                          setDocEncoding(nextEnc);
                          if (uploadedDoc) {
                            runExtraction(uploadedDoc.buffer, uploadedDoc.name, nextEnc);
                          }
                        }}
                        style={{ fontSize: '0.78rem', background: '#fff', flex: 1 }}
                      >
                        <option value="auto">Auto Detect (Unicode / Visual Tamil / Legacy)</option>
                        <option value="unicode">Standard Unicode (UTF-8 / Tamil / English)</option>
                        <option value="vanavil">Legacy Tamil — Vanavil / STMZH</option>
                        <option value="bamini">Legacy Tamil — Bamini</option>
                        <option value="tscii">Legacy Tamil — TSCII</option>
                        <option value="tab">Legacy Tamil — TAB</option>
                      </select>
                      {uploadedDoc && (
                        <button
                          type="button"
                          className="btn btn-outline"
                          onClick={() => runExtraction(uploadedDoc.buffer, uploadedDoc.name, docEncoding)}
                          style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', background: '#fff', whiteSpace: 'nowrap' }}
                          title="Re-extract document with selected encoding"
                        >
                          <RefreshCw size={13} /> Re-Extract
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.75rem', color: '#ea580c' }}>Or PDF Storage/Doc URL</label>
                    <input 
                      type="url" 
                      className="form-control" 
                      placeholder="https://firebasestorage.googleapis.com/..." 
                      value={bookForm.pdfUrl} 
                      onChange={e => setBookForm({ ...bookForm, pdfUrl: e.target.value })} 
                      style={{ fontSize: '0.8rem', background: '#fff' }} 
                    />
                  </div>
                  
                  {extractingPdf ? (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: '#8b5cf6', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <Loader2 size={14} className="spin" /> Converting document to clean UTF-8 JSON chapters...
                    </div>
                  ) : extractError ? (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: '#dc2626', fontWeight: 600, background: '#fef2f2', padding: '0.5rem', borderRadius: '6px', border: '1px solid #fecaca', display: 'flex', alignItems: 'flex-start', gap: '0.35rem' }}>
                      <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                      <span>{extractError}</span>
                    </div>
                  ) : extractionMeta ? (
                    <div style={{ marginTop: '0.6rem', fontSize: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                      <div style={{ color: '#059669', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <CheckCircle2 size={14} />
                        <span>
                          Extracted {chapters.length} sections ({extractionMeta.totalParagraphs} paragraphs, {extractionMeta.totalWords} words)
                        </span>
                        <span style={{ background: '#d1fae5', color: '#065f46', padding: '0.1rem 0.45rem', borderRadius: '10px', fontSize: '0.7rem' }}>
                          {extractionMeta.language?.label || 'Unicode'} • {String(extractionMeta.encoding || 'unicode').toUpperCase()}
                        </span>
                      </div>
                      {(extractionMeta.warnings || []).map((w, wIdx) => (
                        <div key={wIdx} style={{ color: '#b45309', background: '#fef3c7', padding: '0.45rem 0.6rem', borderRadius: '6px', border: '1px solid #fde68a', display: 'flex', alignItems: 'flex-start', gap: '0.35rem', fontWeight: 600 }}>
                          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  ) : bookForm.pdfUrl ? (
                    <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: '#10b981', fontWeight: 600 }}>
                      ✓ Attached PDF URL Active
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Dedicated Book JSON Upload Card */}
              <div style={{ border: '2px dashed #6366f1', padding: '1rem 1.25rem', borderRadius: '10px', background: '#eef2ff', marginBottom: '1.1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                  <div style={{ width: '40px', height: '40px', borderRadius: '8px', background: '#e0e7ff', color: '#4f46e5', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Code size={20} />
                  </div>
                  <div>
                    <div style={{ fontSize: '0.875rem', fontWeight: 700, color: '#3730a3' }}>Upload Book JSON (.json)</div>
                    <div style={{ fontSize: '0.75rem', color: '#4338ca' }}>
                      Directly import Tamil, English, or multilingual chapters JSON (supports full book JSON or chapters array)
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => jsonFileInputRef.current?.click()}
                    style={{ background: '#4f46e5', fontSize: '0.8rem', padding: '0.45rem 0.95rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
                  >
                    <Upload size={14} /> Upload JSON File
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      const sample = {
                        title: 'திருக்குறள் (Sample Book)',
                        author: 'திருவள்ளுவர்',
                        category: categories[0]?.name || 'Self Help',
                        language: 'ta',
                        price: 20,
                        description: 'Sample Tamil + English UTF-8 JSON template for Bookkaboo.',
                        chapters: [
                          {
                            id: 'chapter_1',
                            title: 'அதிகாரம் 1: கடவுள் வாழ்த்து',
                            content: [
                              'அகர முதல எழுத்தெல்லாம் ஆதி பகவன் முதற்றே உலகு.',
                              'English or Tamil paragraphs can be placed directly in this array.'
                            ]
                          }
                        ]
                      };
                      const blob = new Blob([JSON.stringify(sample, null, 2)], { type: 'application/json;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'book_sample_template.json';
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                    style={{ background: '#fff', fontSize: '0.78rem', padding: '0.45rem 0.85rem', color: '#4338ca', borderColor: '#c7d2fe' }}
                  >
                    <Download size={14} /> Sample JSON
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Description</label>
                <textarea className="form-control" rows="3" placeholder="Write a description for this book..." value={bookForm.description} onChange={e => setBookForm({ ...bookForm, description: e.target.value })}></textarea>
              </div>
            </>
          )}

          {activeTab === 'chapters' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', background: '#f8fafc', padding: '0.75rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-dark)' }}>Dynamic Chapter & Paragraph Content</h3>
                  <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Each paragraph is rendered dynamically in the mobile app, supporting Tamil/English fonts, themes, and Audio TTS.</p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => handleRepairExistingChapters(docEncoding)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: '#0369a1', borderColor: '#bae6fd', background: '#f0f9ff' }}
                    title="Fix broken Tamil spacing, visual-order vowel signs, NFC Unicode, or convert Bamini/TSCII text"
                  >
                    <Wrench size={14} /> Fix Tamil / Normalize Text
                  </button>
                  <button type="button" className="btn btn-outline" onClick={handleAddChapter} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.8rem' }}>
                    <Plus size={14} /> Add Chapter
                  </button>
                </div>
              </div>

              {chapters.map((ch, idx) => (
                <div key={idx} style={{ background: '#fff', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '1.25rem', marginBottom: '1rem' }}>
                  <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--primary)', background: 'var(--primary-light)', padding: '0.25rem 0.6rem', borderRadius: '6px' }}>
                      #{idx + 1}
                    </span>
                    <input
                      type="text"
                      className="form-control"
                      value={ch.title}
                      onChange={e => handleUpdateChapterTitle(idx, e.target.value)}
                      placeholder="Chapter Title"
                      style={{ fontWeight: 700, fontSize: '0.9rem' }}
                    />
                    <button type="button" className="btn-icon" onClick={() => handleDeleteChapter(idx)} style={{ color: 'var(--danger)' }} title="Delete Chapter">
                      <Trash2 size={16} />
                    </button>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label" style={{ fontSize: '0.75rem' }}>Paragraphs (Separate paragraphs with blank lines):</label>
                    <textarea
                      className="form-control"
                      rows="5"
                      value={Array.isArray(ch.content) ? ch.content.join('\n\n') : String(ch.content || '')}
                      onChange={e => handleUpdateChapterContent(idx, e.target.value)}
                      placeholder="Enter paragraphs for this chapter..."
                      style={{ fontSize: '0.85rem', lineHeight: '1.6' }}
                    />
                    <div style={{ fontSize: '0.725rem', color: 'var(--text-muted)', marginTop: '0.25rem', textAlign: 'right' }}>
                      {Array.isArray(ch.content) ? ch.content.length : 1} paragraph(s) in this chapter
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'games' && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', background: '#f8fafc', padding: '1rem', borderRadius: '12px', border: '1px solid var(--border-color)', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <h3 style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text-dark)' }}>Interactive Book Games (Quiz & Words)</h3>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    Generated automatically from book title/metadata or customizable for mobile game screens.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      const fullChapterText = chapters.map(ch => (Array.isArray(ch.content) ? ch.content.join(' ') : String(ch.content || ''))).join(' ');
                      const newQ = generateAutoQuiz(bookQuizzes, bookForm.title, bookForm.author, 4, fullChapterText);
                      const newW = generateAutoWords(bookWords, fullChapterText, 4);

                      if (newQ.length === 0 && newW.length === 0) {
                        alert('All questions and words in the pool have already been generated for this book!');
                        return;
                      }

                      // Replace with fresh set or merge without duplicates
                      setBookQuizzes(newQ.length >= 4 ? newQ : [...bookQuizzes, ...newQ]);
                      setBookWords(newW.length >= 4 ? newW : [...bookWords, ...newW]);
                    }}
                    style={{ color: '#8b5cf6', borderColor: '#c4b5fd', background: '#f5f3ff', fontSize: '0.8rem' }}
                  >
                    <Sparkles size={14} /> Re-Generate Games (New Words & Quiz)
                  </button>
                </div>
              </div>

              {/* Game 1: Book Quiz Questions */}
              <div style={{ marginBottom: '2rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--primary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    1. Book Quiz Questions ({bookQuizzes.length})
                  </h4>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      // Generate a brand new unique question from the quiz pool
                      const freshQuestions = generateAutoQuiz(bookQuizzes, bookForm.title, bookForm.author, 1);
                      if (freshQuestions && freshQuestions.length > 0) {
                        setBookQuizzes([...bookQuizzes, freshQuestions[0]]);
                      } else {
                        setBookQuizzes([...bookQuizzes, {
                          id: `q_${Date.now()}`,
                          question: `Custom Question ${bookQuizzes.length + 1}`,
                          options: ['Option 1', 'Option 2', 'Option 3', 'Option 4'],
                          correctAnswer: 'Option 1'
                        }]);
                      }
                    }}
                    style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem' }}
                  >
                    <Plus size={13} /> Add Quiz Question
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                  {bookQuizzes.map((q, qIdx) => (
                    <div key={qIdx} style={{ background: '#fff', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '1rem' }}>
                      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--primary)', background: 'var(--primary-light)', padding: '0.2rem 0.5rem', borderRadius: '6px' }}>
                          Q{qIdx + 1}
                        </span>
                        <input
                          type="text"
                          className="form-control"
                          value={q.question}
                          onChange={e => {
                            const updated = [...bookQuizzes];
                            updated[qIdx].question = e.target.value;
                            setBookQuizzes(updated);
                          }}
                          placeholder="Question"
                          style={{ fontWeight: 700, fontSize: '0.875rem' }}
                        />
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => setBookQuizzes(bookQuizzes.filter((_, i) => i !== qIdx))}
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                        {(q.options || []).map((opt, oIdx) => {
                          const isCorrect = q.correctAnswer === opt && opt !== '';
                          return (
                            <div 
                              key={oIdx} 
                              onClick={() => {
                                const updated = [...bookQuizzes];
                                updated[qIdx].correctAnswer = opt;
                                setBookQuizzes(updated);
                              }}
                              style={{ 
                                display: 'flex', 
                                alignItems: 'center', 
                                gap: '0.5rem',
                                padding: '0.35rem 0.5rem',
                                borderRadius: '8px',
                                border: isCorrect ? '2px solid #10b981' : '1px solid #e2e8f0',
                                background: isCorrect ? '#ecfdf5' : '#ffffff',
                                cursor: 'pointer'
                              }}
                            >
                              <input
                                type="radio"
                                id={`book_q_${qIdx}_opt_${oIdx}`}
                                name={`correct_radio_${qIdx}`}
                                checked={isCorrect}
                                onChange={() => {
                                  const updated = [...bookQuizzes];
                                  updated[qIdx].correctAnswer = opt;
                                  setBookQuizzes(updated);
                                }}
                                style={{ accentColor: '#10b981', cursor: 'pointer', width: '16px', height: '16px' }}
                                title="Mark as correct answer"
                              />
                              <input
                                className="form-control"
                                value={opt}
                                onClick={e => e.stopPropagation()}
                                onChange={e => {
                                  const updated = [...bookQuizzes];
                                  const oldOpt = updated[qIdx].options[oIdx];
                                  updated[qIdx].options[oIdx] = e.target.value;
                                  if (updated[qIdx].correctAnswer === oldOpt) {
                                    updated[qIdx].correctAnswer = e.target.value;
                                  }
                                  setBookQuizzes(updated);
                                }}
                                placeholder={`Option ${oIdx + 1}`}
                                style={{ fontSize: '0.8rem', padding: '0.35rem 0.5rem', background: '#fff' }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Game 2: Word Scramble Puzzles */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: 800, color: '#4f46e5', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    2. Word Scramble Puzzles ({bookWords.length})
                  </h4>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      const freshWordObj = generateAutoWords(bookWords, '', 1)[0] || {
                        word: 'NOVEL',
                        clue: 'A long work of narrative fiction'
                      };
                      setBookWords([...bookWords, {
                        id: `w_${Date.now()}`,
                        word: freshWordObj.word,
                        clue: freshWordObj.clue
                      }]);
                    }}
                    style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem' }}
                  >
                    <Plus size={13} /> Add Word Puzzle
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  {bookWords.map((w, wIdx) => (
                    <div key={wIdx} style={{ background: '#fff', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '1rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#4f46e5' }}>Word #{wIdx + 1}</span>
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => setBookWords(bookWords.filter((_, i) => i !== wIdx))}
                          style={{ color: 'var(--danger)' }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div style={{ marginBottom: '0.5rem' }}>
                        <label style={{ fontSize: '0.725rem', fontWeight: 700, color: 'var(--text-muted)' }}>Target Word (Single Word):</label>
                        <input
                          className="form-control"
                          value={w.word}
                          onChange={e => {
                            const updated = [...bookWords];
                            const val = e.target.value.replace(/\s+/g, '').normalize('NFC');
                            updated[wIdx].word = /^[A-Za-z]+$/.test(val) ? val.toUpperCase() : val;
                            setBookWords(updated);
                          }}
                          placeholder="e.g. THEME or தமிழ்"
                          style={{ fontWeight: 800, color: '#4f46e5', fontSize: '0.85rem' }}
                        />
                      </div>

                      <div>
                        <label style={{ fontSize: '0.725rem', fontWeight: 700, color: 'var(--text-muted)' }}>Clue:</label>
                        <input
                          className="form-control"
                          value={w.clue}
                          onChange={e => {
                            const updated = [...bookWords];
                            updated[wIdx].clue = e.target.value;
                            setBookWords(updated);
                          }}
                          placeholder="Clue description..."
                          style={{ fontSize: '0.8rem' }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'json' && (() => {
            const normalizedPreviewChapters = normalizeChaptersArray(chapters, docEncoding);
            const fullTextForLang = normalizedPreviewChapters.map(ch => `${ch.title} ${ch.content.join(' ')}`).join(' ');
            const detectedLang = detectBookLanguage(fullTextForLang);
            const resolvedLangCode = bookForm.language && bookForm.language !== 'auto' ? bookForm.language : detectedLang.code;
            const previewPayload = {
              id: editingBook?.id || 'generated_book_id',
              title: (bookForm.title || 'Untitled Book').normalize('NFC'),
              author: (bookForm.author || 'Unknown').normalize('NFC'),
              category: bookForm.category,
              language: resolvedLangCode,
              price: Number(bookForm.price),
              description: (bookForm.description || '').normalize('NFC'),
              cover: bookForm.cover || 'https://...',
              pdfUrl: bookForm.pdfUrl || 'https://...',
              hasTextJson: normalizedPreviewChapters.length > 0,
              chapters: normalizedPreviewChapters
            };
            const jsonString = JSON.stringify(previewPayload, null, 2);
            const jsonSizeKb = (new TextEncoder().encode(jsonString).length / 1024).toFixed(1);

            return (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem', background: '#f8fafc', padding: '0.75rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-dark)' }}>
                      Language: <span style={{ color: 'var(--primary)' }}>{detectedLang.label} ({resolvedLangCode})</span>
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>•</span>
                    <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      {normalizedPreviewChapters.length} section(s) • {jsonSizeKb} KB UTF-8
                    </span>
                    {Number(jsonSizeKb) > 850 && (
                      <span style={{ fontSize: '0.72rem', fontWeight: 700, background: '#dbeafe', color: '#1e40af', padding: '0.15rem 0.5rem', borderRadius: '10px' }}>
                        Auto-saved via subcollection (exceeds 1 MB single-doc limit)
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => jsonFileInputRef.current?.click()}
                      style={{ background: '#4f46e5', fontSize: '0.76rem', padding: '0.35rem 0.75rem' }}
                    >
                      <Upload size={13} /> Upload .json
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => handleRepairExistingChapters(docEncoding)}
                      style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem' }}
                    >
                      <Wrench size={13} /> Normalize Tamil/Unicode
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        navigator.clipboard?.writeText(jsonString);
                        setCopiedJson(true);
                        setTimeout(() => setCopiedJson(false), 1800);
                      }}
                      style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem' }}
                    >
                      {copiedJson ? <Check size={13} color="#10b981" /> : <Copy size={13} />}
                      {copiedJson ? 'Copied!' : 'Copy JSON'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${(bookForm.title || 'book').replace(/[^\p{L}\p{N}_-]+/gu, '_')}.json`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem' }}
                    >
                      <Download size={13} /> Download .json
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        if (!jsonEditMode) {
                          setJsonDraft(JSON.stringify(normalizedPreviewChapters, null, 2));
                          setJsonError('');
                          setJsonEditMode(true);
                        } else {
                          setJsonEditMode(false);
                          setJsonError('');
                        }
                      }}
                      style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem', color: jsonEditMode ? '#dc2626' : '#4f46e5' }}
                    >
                      {jsonEditMode ? 'Cancel Edit' : 'Edit Chapters JSON'}
                    </button>
                  </div>
                </div>

                {jsonEditMode ? (
                  <div style={{ background: '#1e293b', color: '#f8fafc', padding: '1rem', borderRadius: '8px', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#38bdf8' }}>Edit / Paste Chapters JSON Array</span>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ fontSize: '0.75rem', padding: '0.3rem 0.85rem' }}
                        onClick={() => {
                          try {
                            const parsed = JSON.parse(jsonDraft);
                            const arr = Array.isArray(parsed) ? parsed : parsed?.chapters;
                            if (!Array.isArray(arr) || arr.length === 0) {
                              setJsonError('JSON must be a non-empty chapters array (or object with "chapters" array).');
                              return;
                            }
                            const cleaned = normalizeChaptersArray(arr, 'unicode');
                            setChapters(cleaned);
                            setJsonError('');
                            setJsonEditMode(false);
                          } catch (err) {
                            setJsonError('Invalid JSON syntax: ' + err.message);
                          }
                        }}
                      >
                        Apply & Validate JSON
                      </button>
                    </div>
                    {jsonError && (
                      <div style={{ background: '#7f1d1d', color: '#fecaca', padding: '0.5rem 0.75rem', borderRadius: '6px', fontSize: '0.78rem', marginBottom: '0.5rem' }}>
                        {jsonError}
                      </div>
                    )}
                    <textarea
                      value={jsonDraft}
                      onChange={e => setJsonDraft(e.target.value)}
                      rows={16}
                      style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.78rem', background: '#0f172a', color: '#f8fafc', border: '1px solid #334155', borderRadius: '6px', padding: '0.85rem', lineHeight: 1.5 }}
                    />
                  </div>
                ) : (
                  <div style={{ background: '#1e293b', color: '#f8fafc', padding: '1rem', borderRadius: '8px', marginBottom: '1rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#38bdf8' }}>Mobile Firestore Document JSON Structure (UTF-8)</span>
                      <span style={{ fontSize: '0.725rem', color: '#94a3b8' }}>Valid UTF-8 Unicode • Ready for Mobile Reader</span>
                    </div>
                    <pre style={{ fontSize: '0.75rem', fontFamily: 'monospace', maxHeight: '380px', overflowY: 'auto', background: '#0f172a', padding: '1rem', borderRadius: '6px', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                      {jsonString}
                    </pre>
                  </div>
                )}

                <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  💡 <b>Mobile App Integration:</b> The mobile React Native app fetches this `chapters` JSON array (with `language: "{resolvedLangCode}"`) from Firestore. Inside `reader.tsx`, FlashList iterates over `chapters[currentChapterIndex].content` to render paragraph cards dynamically with customizable fonts, themes, and `expo-speech` Audio Reader!
                </p>
              </div>
            );
          })()}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '1rem', marginTop: '1.5rem', paddingTop: '1rem', borderTop: '1px solid var(--border-color)' }}>
            <button type="button" className="btn btn-outline" onClick={() => navigate('/books')}>Cancel</button>
            <button type="submit" className="btn btn-primary" style={{ padding: '0.7rem 1.8rem' }} disabled={loading}>
              {loading ? (
                <>
                  <Loader2 size={16} className="spin" /> Uploading & Saving...
                </>
              ) : editingBook ? 'Save Changes' : 'Save Book & Chapters'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

