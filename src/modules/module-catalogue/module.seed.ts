/**
 * Initial catalogue. Only Task Tracker is included by default. The other modules are visible
 * but locked and NOT purchasable: no prices have been decided yet, so none are invented here.
 * An administrator sets price and purchasability later.
 */
export const DEFAULT_MODULES = [
  {
    slug: 'tasks',
    name: 'Task Tracker',
    description: 'Plan, prioritise and finish what matters, with projects, due dates and progress stats.',
    icon: 'check-square',
    includedByDefault: true,
    sortOrder: 10,
    features: [
      'Tasks with status and priority',
      'Due dates, tags and projects',
      'Search, filters and sorting',
      'Upcoming and overdue views',
      'Productivity statistics',
    ],
  },
  { slug: 'expenses', name: 'Expense Tracker', description: 'See where your money goes and keep spending on track.', icon: 'wallet', sortOrder: 20 },
  { slug: 'fitness', name: 'Fitness Tracker', description: 'Log workouts and watch your consistency build.', icon: 'dumbbell', sortOrder: 30 },
  { slug: 'investments', name: 'Investment Tracker', description: 'Keep every holding and its performance in one view.', icon: 'trending-up', sortOrder: 40 },
  { slug: 'habits', name: 'Habit Tracker', description: 'Build routines and protect your streaks.', icon: 'repeat', sortOrder: 50 },
  { slug: 'goals', name: 'Goals Tracker', description: 'Turn big ambitions into milestones you can measure.', icon: 'target', sortOrder: 60 },
  { slug: 'learning', name: 'Learning Tracker', description: 'Track courses, books and skills as you grow.', icon: 'book-open', sortOrder: 70 },
  { slug: 'journal', name: 'Journal & Notes', description: 'A private place for thoughts, ideas and reflection.', icon: 'notebook-pen', sortOrder: 80 },
] as const;
