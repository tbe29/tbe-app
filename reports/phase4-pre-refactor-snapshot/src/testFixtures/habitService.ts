const weekday = new Date().getDay()
export async function listHabits() { return [{ id: 'fixture-habit', title: 'Đi bộ', activeDays: [weekday], completedDates: [], createdAt: '', updatedAt: '' }] }
export async function updateHabit() { return {} }
export async function createHabit() { return {} }
export async function deleteHabit() { return {} }
