const day = new Date().toLocaleDateString('en-CA')
export async function listTasks() { return [{ id: 'fixture-task', title: 'Hoàn thiện MyLife', notes: '', dueDate: day, completed: false, createdAt: '', updatedAt: '' }] }
export async function updateTask() { return {} }
export async function createTask() { return {} }
export async function deleteTask() { return {} }
