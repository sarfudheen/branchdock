import { describe, expect, it } from 'vitest';
import { WorktreeManagerError } from '../../src/errors.js';
import {
  expandWithDependencies,
  expandWithDependents,
  expandWithNeighborhood,
  topologicalOrder,
} from '../../src/processes/service-graph.js';

const services = [
  { name: 'frontend', dependsOn: ['backend'] },
  { name: 'backend', dependsOn: ['debug'] },
  { name: 'debug', dependsOn: [] },
  { name: 'worker', dependsOn: [] },
  { name: 'docs', dependsOn: [] },
];

describe('service graph', () => {
  it('orders dependencies before dependents and keeps independent order stable', () => {
    expect(topologicalOrder(services).map((service) => service.name)).toEqual([
      'debug',
      'backend',
      'frontend',
      'worker',
      'docs',
    ]);
  });

  it('detects cycles', () => {
    expect(() =>
      topologicalOrder([
        { name: 'a', dependsOn: ['b'] },
        { name: 'b', dependsOn: ['a'] },
      ]),
    ).toThrowError(WorktreeManagerError);
  });

  it('expands start selection with transitive dependencies', () => {
    expect(expandWithDependencies(services, ['frontend'])).toEqual(['debug', 'backend', 'frontend']);
    expect(expandWithDependencies(services, ['worker'])).toEqual(['worker']);
    expect(expandWithDependencies(services)).toEqual(['debug', 'backend', 'frontend', 'worker', 'docs']);
    expect(expandWithDependencies(services, [])).toHaveLength(5);
  });

  it('expands stop selection with running dependents in reverse order', () => {
    expect(expandWithDependents(services, ['debug'])).toEqual(['frontend', 'backend', 'debug']);
    expect(expandWithDependents(services, ['backend'])).toEqual(['frontend', 'backend']);
    expect(expandWithDependents(services, ['worker'])).toEqual(['worker']);
    expect(expandWithDependents(services)).toEqual(['docs', 'worker', 'frontend', 'backend', 'debug']);
  });

  it('expands restart selection with dependencies and dependents', () => {
    expect(expandWithNeighborhood(services, ['backend'])).toEqual(['debug', 'backend', 'frontend']);
  });

  it('rejects unknown service names', () => {
    for (const fn of [expandWithDependencies, expandWithDependents, expandWithNeighborhood]) {
      try {
        fn(services, ['ghost']);
        expect.unreachable('should throw');
      } catch (error) {
        expect(error).toBeInstanceOf(WorktreeManagerError);
        expect((error as WorktreeManagerError).code).toBe('SERVICE_NOT_FOUND');
      }
    }
  });
});
