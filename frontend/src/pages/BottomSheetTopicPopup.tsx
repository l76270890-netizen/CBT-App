import { useState, useMemo } from 'react';
import { API_URL } from '../config';
import { apiRequest } from '../api';
import QuestionImage from '../components/QuestionImage';
import { getAllQuestions, putQuestion } from '../offline/indexedDB';
import { saveOfflineAttempt, saveDraft, loadDraft, clearDraft, saveExamResult } from '../offline/attempts';
import { syncPendingAttempts } from '../offline/sync';
import { queueStudyActivity } from '../offline/study';
import { toAnswerIndex } from '../answerUtils';
import { restoreRemainingSeconds } from '../offline/syncUtils';

type QuestionData = {
  id: string;
  subject: string;
  question: string;
  imageUrl?: string;
  options: string[];
  answer: number;
  explanation?: string;
  topic: string;
};

export default function BottomSheetTopicPopup({ initialTopic: string }: { initialTopic: string }) {
  const [fetched, setFetched] = useState<QuestionData[]>([]);
  const [currentTopic, setCurrentTopic] = useState(initialTopic);
  const [showLoading, setShowLoading] = useState(true);

  const fetchQuestions = async () => {
    if (!navigator.onLine) return;
    const queryParams = new URLSearchParams();
    if (testConfig.examId) queryParams.set('examId', String(testConfig.examId));
    if (currentTopic) queryParams.set('subject', currentTopic);
    if (testConfig.year && testConfig.year !== 'All Years' && testConfig.year !== 'All') queryParams.set('year', String(testConfig.year));
    try {
      const res = await fetch(`${API_URL}/api/questions?${queryParams}`, { credentials: 'include' });
      const payload = await res.json();
      const data = Array.isArray(payload) ? payload : Array.isArray((payload as any)?.questions) ? (payload as any).questions : [];
      const mapped = data.map((d: any) => ({
        id: String(d.id ?? `${currentTopic}-${String(d.question || '').slice(0, 40)}`),
        subject: d.subject || currentTopic,
        question: d.question,
        imageUrl: d.imageUrl || d.image_url || undefined,
        options: Array.isArray(d.options)? d.options : Object.values(d.options || {}),
        answer: toAnswerIndex(d.answer ?? d.correctAnswer),
        explanation: d.explanation || '',
        topic: d.topic || ''
      })).filter((m: any) => m.question && Array.isArray(m.options) && m.options.length > 0);
      setFetched(mapped);
    } catch (error) {
      console.warn('Could not load questions for topic', error);
      setFetched([]);
    }
  };

  const updateFetched = async () => {
    if (!fetched.length) return;
    const byId = new Map(fetched.map(q => [q.id, q]));
    const updated: QuestionData[] = [];
    for (const item of byId.values()) {
      updated.push({
        id: item.id,
        subject: item.subject,
        question: item.question,
        imageUrl: item.imageUrl,
        options: item.options,
        answer: item.answer,
        explanation: item.explanation,
        topic: item.topic
      });
    }
    setFetched(updated);
  };

  const groupByTopic = () => {
    const map = new Map<string, QuestionData[]>();
    for (const q of fetched) {
      const t = String(q.topic || '').trim() || 'Other';
      if (t === 'All') continue;
      if (!map.has(t)) map.set(t, []);
      map.get(t)!.push(q);
    }
    return map;
  };

  const totalQuestionsForTopic = (topic: string) => {
    const map = groupByTopic();
    const count = map.get(topic)?.length ?? 0;
    return count;
  };

  const availableTopics = [...new Set(fetched.map(q => String(q.topic || '').trim()))];

  const selectedTopic = currentTopic;

  const topicsList = availableTopics.filter(t => t !== 'All');

  return (
    <div className="bottom-sheet" style={{ position: 'fixed', bottom: 0, right: 0, width: '100%', height: '100%', zIndex: 999 }}>
      <div className="sheet-header">
        <h2>Select a topic to practice</h2>
      </div>
      <div className="sheet-body">
        <div className="sheet-topbar">
          <div className="drag-handle" style={{ background: '#1E1E20', border: 'none', padding: '8px 16px', cursor: 'grabbing', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', color: '#fff' }}>
            …
          </div>
        </div>
        <div className="sheet-tabs">
          {availableTopics.map(topic => (
            <button
              key={topic}
              className={`sheet-tab ${topic === selectedTopic ? ' active' : ''}`}
              onClick={() => setCurrentTopic(topic)}
            >
              {topic}
            </button>
          ))}
        </div>
        <div className="sheet-questions">
          {topicsList.map(topic => {
            const questions = groupByTopic().get(topic) || [];
            const count = totalQuestionsForTopic(topic);
            return (
              <div key={topic} className="sheet-topic-card">
                <span className="topic-label">{topic}</span>
                <div className="topic-count">{count} Qs</div>
                <div className="topic-questions">
                  {questions.map((q, idx) => (
                    <button key={idx} className={`question-card ${idx === 0 ? 'active' : ''}`} onClick={() => {
                      setCurrentTopic(idx + 1);
                    }}>
                      {idx + 1}. {q.question}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
