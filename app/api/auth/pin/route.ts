import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const { pin } = await req.json();
    const correctPin = process.env.APP_PIN || '1234';

    if (!pin || pin.toString().trim() !== correctPin.toString().trim()) {
      return NextResponse.json({ success: false, error: 'Incorrect PIN' }, { status: 401 });
    }

    return NextResponse.json({ success: true, message: 'Authenticated' });
  } catch (error) {
    return NextResponse.json({ success: false, error: 'Validation failed' }, { status: 500 });
  }
}
