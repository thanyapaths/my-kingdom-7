import examJson from "./data/exam_questions.json" with { type: "json" };
import { ExamQuestionsFile, type ExamQuestionDef } from "./schemas/court.ts";

/**
 * SERVER ONLY — the exam question bank with its answers (GAME_SPEC 7.1, exam_questions.json).
 * It is deliberately not exported from "@mk7/shared" (index.ts) so the client bundle never contains it; the game
 * server imports it as "@mk7/shared/exam". Questions are original or about real history (GAME_SPEC 0.7).
 * TODO(content): 50 questions are enough to start; grow the bank (and avoid repeating last week's draw) before launch.
 */
export interface ExamBank {
  questions: ExamQuestionDef[];
  byId: Map<string, ExamQuestionDef>;
}

export function loadExamBank(raw: unknown = examJson): ExamBank {
  const questions = ExamQuestionsFile.parse(raw);
  return { questions, byId: new Map(questions.map((q) => [q.id, q])) };
}

/** Checks the bank against court.json: unique ids, enough questions for one exam, unique choices. */
export function validateExamBank(bank: ExamBank, questionsPerExam: number): string[] {
  const errors: string[] = [];
  if (bank.byId.size !== bank.questions.length) errors.push("exam questions: duplicate ids");
  if (bank.questions.length < questionsPerExam)
    errors.push(`exam questions: ${bank.questions.length} in the bank, an exam needs ${questionsPerExam}`);
  for (const q of bank.questions) {
    for (const lang of ["th", "en"] as const)
      if (new Set(q.choices.map((c) => c[lang])).size !== q.choices.length)
        errors.push(`exam question ${q.id}: duplicate ${lang} choices`);
  }
  return errors;
}
