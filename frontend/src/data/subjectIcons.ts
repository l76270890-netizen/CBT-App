import { Atom, BookOpen, BookText, Calculator, ChartNoAxesCombined, Cross, Dna, FlaskConical, Globe2, Landmark, Monitor, ReceiptText, Sprout, Store } from 'lucide-react'

/**
 * Canonical subject icon map shared by the Subjects page and the Review page
 * so every screen shows the exact same icon for the same subject.
 * Lookup keys are lowercase subject names; unmatched subjects fall back to
 * the BookOpen icon.
 */
export const subjectIconMap: Record<string, typeof Atom> = {
  'physics': Atom,
  'principles of accounts': ReceiptText,
  'principles of accounting': ReceiptText,
  'accounting': ReceiptText,
  'poa': ReceiptText,
  'mathematics': Calculator,
  'maths': Calculator,
  'math': Calculator,
  'use of english': BookOpen,
  'english language': BookOpen,
  'english': BookOpen,
  'geography': Globe2,
  'commerce': Store,
  'literature': BookText,
  'literature in english': BookText,
  'economics': ChartNoAxesCombined,
  'government': Landmark,
  'crs': Cross,
  'crk': Cross,
  'christian religious studies': Cross,
  'christian religious knowledge': Cross,
  'chemistry': FlaskConical,
  'agricultural science': Sprout,
  'agriculture': Sprout,
  'computer science': Monitor,
  'computer studies': Monitor,
  'biology': Dna,
}

export function getSubjectIcon(subject: string): typeof Atom {
  return subjectIconMap[String(subject || '').trim().toLowerCase()] || BookOpen
}
