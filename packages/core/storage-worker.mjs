import {parentPort, workerData} from 'node:worker_threads'
import {discoverVolumes} from './storage.mjs'

parentPort.postMessage(discoverVolumes(workerData.root))
