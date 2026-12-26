// A question UI that hands the questions out as the engine worded them, for tests on their content.
import type { Question, QuestionUi } from "../../src/engine/index.ts";

export const questionsAsGiven: QuestionUi = {
  layOut: (questionnaire): Question[] => [...questionnaire.questions],
  readAnswers: (_, given) => given as ReturnType<QuestionUi["readAnswers"]>,
};
