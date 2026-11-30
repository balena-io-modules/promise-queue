import { setTimeout } from 'node:timers/promises';
import { afterEach, describe, it, mock } from 'node:test';
import { expect } from 'chai';
import { PromiseQueue, TimeoutError } from '../src/index.ts';
import { flush, getRejection } from './helpers/utils.ts';

const maxAge = 1000;

describe('maxAge precision', () => {
	afterEach(() => {
		mock.timers.reset();
	});

	/** Waits until just before the next whole second of process.hrtime() */
	const alignToSecondBoundary = async () => {
		const [, ns] = process.hrtime();
		await setTimeout(Math.max(0, 1000 - ns / 1e6 - 30));
	};

	const settled = (p: Promise<unknown>) => {
		const state = { rejection: undefined as unknown, done: false };
		p.then(
			() => {
				state.done = true;
			},
			(err: unknown) => {
				state.rejection = err;
				state.done = true;
			},
		);
		return state;
	};

	it('does not time out a function that has waited less than maxAge, even across a second boundary', async () => {
		mock.timers.enable({ apis: ['setInterval'] });
		const q = new PromiseQueue({ concurrency: 1, maxAge });
		const timeouts: number[] = [];
		q.metrics.on('timeout', (count: number) => timeouts.push(count));

		const blocker: PromiseWithResolvers<void> = Promise.withResolvers();
		const blocking = q.add(() => blocker.promise);
		await alignToSecondBoundary();
		const queued = q.add(() => 'queued');
		const state = settled(queued);

		// Cross the whole-second boundary while the function is only ~80ms old
		await setTimeout(80);
		mock.timers.tick(1000);
		await flush();
		expect(state.done, 'rejected after ~80ms').to.equal(false);
		expect(timeouts).to.deep.equal([]);

		// Wait until it is really older than maxAge
		await setTimeout(maxAge);
		mock.timers.tick(1000);
		await flush();
		expect(state.done).to.equal(true);
		expect(state.rejection).to.be.instanceOf(TimeoutError);
		expect(timeouts).to.deep.equal([1]);

		blocker.resolve();
		await blocking;
	});

	it('only removes the functions that are older than maxAge', async () => {
		mock.timers.enable({ apis: ['setInterval'] });
		const q = new PromiseQueue({ concurrency: 1, maxAge });
		const timeouts: number[] = [];
		q.metrics.on('timeout', (count: number) => timeouts.push(count));

		const blocker: PromiseWithResolvers<void> = Promise.withResolvers();
		const blocking = q.add(() => blocker.promise);
		const old1 = q.add(() => 'old1');
		const old2 = q.add(() => 'old2');
		const oldStates = [settled(old1), settled(old2)];
		await setTimeout(600);
		// young crosses a whole-second boundary while waiting, which the old
		// whole-second comparison counted as a full second
		await alignToSecondBoundary();
		const young = q.add(() => 'young');
		const youngState = settled(young);

		// old* are now at least 1050ms old, young is ~450ms old
		await setTimeout(450);
		mock.timers.tick(1000);
		await flush();
		for (const state of oldStates) {
			expect(state.done).to.equal(true);
			expect(state.rejection).to.be.instanceOf(TimeoutError);
		}
		expect(youngState.done, 'young function timed out').to.equal(false);
		expect(timeouts).to.deep.equal([2]);

		blocker.resolve();
		await blocking;
		expect(await young).to.equal('young');
		expect(await getRejection(old1)).to.be.instanceOf(TimeoutError);
		expect(timeouts).to.deep.equal([2]);
	});
});
