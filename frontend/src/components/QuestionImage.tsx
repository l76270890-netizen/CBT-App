import { useEffect, useState } from "react";
import { resolveQuestionImageUrl } from "../api";
import { getCachedQuestionImage } from "../offline/questions";

type Props = {
  imageUrl: string;
  className: string;
  alt?: string;
}

function candidatesFor(imageUrl: string): string[] {
  const resolved = resolveQuestionImageUrl(imageUrl);
  const withVersion = resolved.startsWith("/images/")
    ? `${resolved}${resolved.includes("?") ? "&" : "?"}v=2`
    : resolved;
  const normalized = imageUrl.replace(/^\/?uploads\/+/i, "/");
  return Array.from(new Set([withVersion, resolved, imageUrl, normalized].filter(Boolean)));
}

export default function QuestionImage({ imageUrl, className, alt = "Question diagram" }: Props) {
  const [attemptState, setAttemptState] = useState({ imageUrl, attempt: 0 });
  const [cacheState, setCacheState] = useState<{ imageUrl: string; url: string | null; checked: boolean }>({
    imageUrl,
    url: null,
    checked: false,
  });
  const attempt = attemptState.imageUrl === imageUrl ? attemptState.attempt : 0;
  const cachedUrl = cacheState.imageUrl === imageUrl ? cacheState.url : null;
  const cacheChecked = cacheState.imageUrl === imageUrl && cacheState.checked;
  const candidates = candidatesFor(imageUrl);

  useEffect(() => {
    if (attempt < candidates.length) return;
    let active = true;
    void getCachedQuestionImage(imageUrl).then((url) => {
      if (active) {
        setCacheState({ imageUrl, url, checked: true });
      } else if (url) {
        URL.revokeObjectURL(url);
      }
    });
    return () => { active = false; };
  }, [attempt, candidates.length, imageUrl]);

  useEffect(() => () => {
    if (cachedUrl) URL.revokeObjectURL(cachedUrl);
  }, [cachedUrl]);

  if (attempt >= candidates.length) {
    if (cachedUrl) {
      return <img className={className} src={cachedUrl} alt={alt} onError={() => setCacheState({ imageUrl, url: null, checked: true })} />;
    }
    if (!cacheChecked) return null;
    return <p className={`${className} question-image-fallback`} role="status">This diagram could not be loaded.</p>;
  }

  return (
    <img
      key={`${imageUrl}-${attempt}`}
      className={className}
      src={candidates[attempt]}
      alt={alt}
      onError={() => setAttemptState((previous) => ({
        imageUrl,
        attempt: (previous.imageUrl === imageUrl ? previous.attempt : 0) + 1,
      }))}
    />
  );
}